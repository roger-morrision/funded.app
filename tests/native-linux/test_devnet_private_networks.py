"""Offline fixtures only; these tests never inspect or modify Docker."""
import copy
import importlib.util
from pathlib import Path
import unittest


HELPER = Path(__file__).resolve().parents[2] / "scripts/funded-vip-devnet/private_networks.py"
DATABASE = "funded_vip_devnet_database"
CACHE = "funded-vip-devnet_rpc-cache"
RESERVATIONS = {
    DATABASE: {"db": "172.24.0.2", "app": "172.24.0.3", "rpc-gateway": "172.24.0.4",
               "agency-buyback-worker": "172.24.0.5"},
    CACHE: {"rpc-cache": "172.26.0.2", "rpc-gateway": "172.26.0.3"},
}


def fixture():
    config = {"name": "funded-vip-devnet", "networks": {
        "database": {"name": DATABASE, "external": True},
        "rpc-cache": {"name": CACHE, "internal": True}, "default": {}},
        "services": {}, "volumes": {"retained": {"external": True}}}
    inspections = {}
    for physical, members in RESERVATIONS.items():
        logical = "database" if physical == DATABASE else "rpc-cache"
        for service, address in members.items():
            config["services"].setdefault(service, {"image": "unchanged", "networks": {}})["networks"][logical] = None
            row = inspections.setdefault(service, {"Name": "/funded-vip-devnet-" + service + "-1",
                "Config": {"Labels": {"com.docker.compose.project": "funded-vip-devnet",
                                     "com.docker.compose.service": service}},
                "NetworkSettings": {"Networks": {}}})
            row["NetworkSettings"]["Networks"][physical] = {
                "IPAMConfig": {"IPv4Address": address}, "IPAddress": address}
    config["services"]["app"]["networks"]["default"] = {"aliases": ["public-app"]}
    config["services"]["app"]["networks"]["database"] = {
        "aliases": ["app-db"], "priority": 10, "driver_opts": {"fixture": "retained"}}
    return config, list(inspections.values())


class PrivateNetworkReservationsTests(unittest.TestCase):
    def module(self):
        spec = importlib.util.spec_from_file_location("devnet_private_networks", HELPER)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def preserve(self, config, inspections):
        self.assertTrue(HELPER.is_file(), "Private network reservation helper is missing.")
        spec = importlib.util.spec_from_file_location("devnet_private_networks", HELPER)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.preserve_private_network_reservations(config, inspections)

    def test_preserves_all_explicit_reservations_without_mutating_inputs(self):
        config, inspections = fixture()
        before = copy.deepcopy((config, inspections))
        result = self.preserve(config, inspections)
        for physical, members in RESERVATIONS.items():
            logical = "database" if physical == DATABASE else "rpc-cache"
            for service, address in members.items():
                self.assertEqual(result["services"][service]["networks"][logical]["ipv4_address"], address)
        self.assertEqual((config, inspections), before)
        self.assertEqual(result["services"]["app"]["networks"]["default"], {"aliases": ["public-app"]})
        self.assertEqual(result["services"]["app"]["networks"]["database"], {
            "aliases": ["app-db"], "priority": 10, "driver_opts": {"fixture": "retained"}, "ipv4_address": "172.24.0.3"})
        self.assertEqual(result["volumes"], config["volumes"])
        self.assertEqual(self.preserve(result, inspections), result)
        result["volumes"]["retained"]["external"] = False
        self.assertTrue(config["volumes"]["retained"]["external"])

    def test_accepts_exact_physical_network_keys_and_list_attachments(self):
        config, inspections = fixture()
        for logical, physical in [("database", DATABASE), ("rpc-cache", CACHE)]:
            config["networks"].pop(logical)
            config["networks"][physical] = {"external": True}
            for service in config["services"].values():
                if logical in service["networks"]:
                    service["networks"][physical] = service["networks"].pop(logical)
        config["services"]["app"]["networks"] = [DATABASE, "default"]
        result = self.preserve(config, inspections)
        self.assertEqual(result["services"]["app"]["networks"][DATABASE], {"ipv4_address": "172.24.0.3"})
        self.assertIsNone(result["services"]["app"]["networks"]["default"])

    def test_rejects_unnamed_physical_key_without_external_true(self):
        for declaration in [{"internal": True}, {"external": False}, {}, None]:
            with self.subTest(declaration=declaration):
                config, inspections = fixture()
                del config["networks"]["rpc-cache"]
                config["networks"][CACHE] = declaration
                for service in config["services"].values():
                    if "rpc-cache" in service["networks"]:
                        service["networks"][CACHE] = service["networks"].pop("rpc-cache")
                with self.assertRaisesRegex(ValueError, "external|name"):
                    self.preserve(config, inspections)

    def test_rejects_dynamic_address_even_when_current_address_matches(self):
        config, inspections = fixture()
        inspections[0]["NetworkSettings"]["Networks"][DATABASE]["IPAMConfig"] = None
        with self.assertRaisesRegex(ValueError, "explicit"):
            self.preserve(config, inspections)

    def test_rejects_live_or_configured_address_mismatches(self):
        for target in ["live", "config"]:
            with self.subTest(target=target):
                config, inspections = fixture()
                if target == "live":
                    inspections[0]["NetworkSettings"]["Networks"][DATABASE]["IPAMConfig"]["IPv4Address"] = "172.24.0.9"
                else:
                    config["services"]["db"]["networks"]["database"] = {"ipv4_address": "172.24.0.9"}
                with self.assertRaisesRegex(ValueError, "address"):
                    self.preserve(config, inspections)

    def test_rejects_missing_or_ambiguous_network_declarations(self):
        for change in [lambda c: c["networks"].pop("database"),
                       lambda c: c["networks"].update({"duplicate": {"name": DATABASE}}),
                       lambda c: c["networks"].update({DATABASE: {"name": "different-network"}})]:
            config, inspections = fixture()
            change(config)
            with self.assertRaises(ValueError):
                self.preserve(config, inspections)

    def test_rejects_missing_expected_config_or_live_attachment(self):
        for target in ["service", "attachment", "inspection", "endpoint"]:
            with self.subTest(target=target):
                config, inspections = fixture()
                if target == "service": del config["services"]["db"]
                elif target == "attachment": del config["services"]["db"]["networks"]["database"]
                elif target == "inspection": inspections.pop(0)
                else: del inspections[0]["NetworkSettings"]["Networks"][DATABASE]
                with self.assertRaises(ValueError):
                    self.preserve(config, inspections)

    def test_rejects_unexpected_config_or_live_private_participants(self):
        for target in ["config", "live"]:
            with self.subTest(target=target):
                config, inspections = fixture()
                if target == "config": config["services"]["unexpected"] = {"networks": ["database"]}
                else:
                    row = copy.deepcopy(inspections[0])
                    row["Config"]["Labels"]["com.docker.compose.service"] = "unexpected"
                    inspections.append(row)
                with self.assertRaisesRegex(ValueError, "Unexpected"):
                    self.preserve(config, inspections)

    def test_rejects_duplicate_or_wrong_project_live_identities(self):
        for target in ["duplicate", "project"]:
            config, inspections = fixture()
            if target == "duplicate": inspections.append(copy.deepcopy(inspections[0]))
            else: inspections[0]["Config"]["Labels"]["com.docker.compose.project"] = "richpad"
            with self.assertRaises(ValueError):
                self.preserve(config, inspections)

    def test_rejects_duplicate_private_addresses_and_network_list_entries(self):
        config, inspections = fixture()
        inspections[1]["NetworkSettings"]["Networks"][DATABASE]["IPAMConfig"]["IPv4Address"] = "172.24.0.2"
        with self.assertRaises(ValueError): self.preserve(config, inspections)
        config, inspections = fixture()
        config["services"]["app"]["networks"] = ["database", "database"]
        with self.assertRaises(ValueError): self.preserve(config, inspections)

    def test_ignores_unrelated_networks_and_inspections(self):
        config, inspections = fixture()
        unrelated = {"Config": {"Labels": {"com.docker.compose.project": "richpad"}},
                     "NetworkSettings": {"Networks": {"richpad-private": {"IPAddress": "172.30.0.2"}}}}
        inspections.append(unrelated)
        config["services"]["unrelated"] = {"networks": ["default"], "command": ["retained"]}
        result = self.preserve(config, inspections)
        self.assertEqual(result["services"]["unrelated"], config["services"]["unrelated"])

    def partial_fixture(self):
        config, inspections = fixture()
        config["networks"].pop("rpc-cache")
        config["services"] = {name: config["services"][name] for name in ["app", "agency-buyback-worker"]}
        config["services"]["agency-buyback-worker"]["command"] = ["retained", "--loop"]
        return config, inspections

    def selected(self, config, inspections, services):
        return self.module().preserve_selected_private_network_reservations(config, inspections, services)

    def test_partial_owner_compose_preserves_only_selected_service_without_inventing_definitions(self):
        config, inspections = self.partial_fixture()
        before = copy.deepcopy((config, inspections))
        result = self.selected(config, inspections, ["app"])
        self.assertEqual(set(result["networks"]), {"database", "default"})
        self.assertEqual(set(result["services"]), {"app", "agency-buyback-worker"})
        self.assertEqual(result["services"]["app"]["networks"]["database"], {
            "aliases": ["app-db"], "priority": 10, "driver_opts": {"fixture": "retained"}, "ipv4_address": "172.24.0.3"})
        self.assertEqual(result["services"]["agency-buyback-worker"], config["services"]["agency-buyback-worker"])
        self.assertEqual((config, inspections), before)
        self.assertEqual(self.selected(result, inspections, ["app"]), result)
        result["services"]["agency-buyback-worker"]["command"].append("changed-result-only")
        self.assertEqual(config["services"]["agency-buyback-worker"]["command"], ["retained", "--loop"])

    def test_partial_multiple_selection_and_exact_physical_list_attachments(self):
        config, inspections = self.partial_fixture()
        result = self.selected(config, inspections, ["app", "agency-buyback-worker"])
        self.assertEqual(result["services"]["app"]["networks"]["database"]["ipv4_address"], "172.24.0.3")
        self.assertEqual(result["services"]["agency-buyback-worker"]["networks"]["database"]["ipv4_address"], "172.24.0.5")
        config["networks"][DATABASE] = {"external": True}
        config["networks"].pop("database")
        config["services"]["app"]["networks"] = [DATABASE, "default"]
        result = self.selected(config, inspections, ["app"])
        self.assertEqual(result["services"]["app"]["networks"], {DATABASE: {"ipv4_address": "172.24.0.3"}, "default": None})
        self.assertEqual(result["services"]["agency-buyback-worker"], config["services"]["agency-buyback-worker"])

    def test_partial_still_validates_every_unselected_live_reservation_first(self):
        changes = [lambda rows: rows.pop(),
                   lambda rows: rows[-1]["NetworkSettings"]["Networks"][CACHE].update(IPAMConfig=None),
                   lambda rows: rows[-1]["Config"]["Labels"].update({"com.docker.compose.project": "foreign"}),
                   lambda rows: rows.append(copy.deepcopy(rows[-1])),
                   lambda rows: rows[-1]["NetworkSettings"]["Networks"][CACHE]["IPAMConfig"].update(IPv4Address="172.26.0.9")]
        for change in changes:
            config, inspections = self.partial_fixture()
            change(inspections)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.selected(config, inspections, ["app"])
        config, inspections = self.partial_fixture()
        inspections[-1]["NetworkSettings"]["Networks"][CACHE]["IPAMConfig"] = None
        with self.assertRaisesRegex(ValueError, "explicit"):
            self.selected({"services": None}, inspections, ["app"])

    def test_partial_gateway_requires_both_real_networks_and_never_synthesizes_missing_one(self):
        config, inspections = fixture()
        config["services"] = {"rpc-gateway": config["services"]["rpc-gateway"]}
        result = self.selected(config, inspections, ["rpc-gateway"])
        self.assertEqual(result["services"]["rpc-gateway"]["networks"], {
            "database": {"ipv4_address": "172.24.0.4"}, "rpc-cache": {"ipv4_address": "172.26.0.3"}})
        config["networks"].pop("rpc-cache")
        with self.assertRaises(ValueError): self.selected(config, inspections, ["rpc-gateway"])

    def test_partial_rejects_selected_missing_conflicting_ambiguous_or_extra_private_attachments(self):
        changes = [lambda c: c["services"]["app"]["networks"].pop("database"),
                   lambda c: c["services"]["app"]["networks"]["database"].update(ipv4_address="172.24.0.9"),
                   lambda c: c["networks"].update(duplicate={"name": DATABASE}),
                   lambda c: c["networks"].update({DATABASE: {"name": "wrong-network"}}),
                   lambda c: c["services"]["app"].update(networks=["database", "database"])]
        for change in changes:
            config, inspections = self.partial_fixture()
            change(config)
            with self.subTest(change=change), self.assertRaises(ValueError): self.selected(config, inspections, ["app"])
        config, inspections = self.partial_fixture()
        config["networks"]["rpc-cache"] = {"name": CACHE}
        config["services"]["app"]["networks"]["rpc-cache"] = None
        with self.assertRaises(ValueError): self.selected(config, inspections, ["app"])

    def test_partial_rejects_empty_duplicate_unknown_or_missing_selected_services(self):
        for services in [[], ["app", "app"], ["unknown"], "app", {"app"}, ["db"]]:
            config, inspections = self.partial_fixture()
            with self.subTest(services=services), self.assertRaises(ValueError): self.selected(config, inspections, services)

    def test_pure_live_validator_proves_six_endpoints_without_compose_and_detaches_result(self):
        _, inspections = fixture()
        before = copy.deepcopy(inspections)
        module = self.module()
        result = module.validate_live_private_network_reservations(inspections)
        self.assertEqual(result, RESERVATIONS)
        self.assertEqual(inspections, before)
        result[DATABASE]["app"] = "changed-result-only"
        self.assertEqual(module.validate_live_private_network_reservations(inspections), RESERVATIONS)


if __name__ == "__main__":
    unittest.main()
