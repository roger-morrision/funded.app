"""Pure Devnet reservation preservation for future audited release tooling.

Not wired into activation. Callers supply a Compose object and Docker container
inspection objects; this module never reads files, runs Docker, or changes endpoints.
Only explicit live IPAM reservations qualify. Dynamic addresses are never copied.
"""
from copy import deepcopy


_PROJECT = "funded-vip-devnet"
_RESERVATIONS = (
    ("funded_vip_devnet_database", (
        ("db", "172.24.0.2"), ("app", "172.24.0.3"),
        ("rpc-gateway", "172.24.0.4"), ("agency-buyback-worker", "172.24.0.5"))),
    ("funded-vip-devnet_rpc-cache", (
        ("rpc-cache", "172.26.0.2"), ("rpc-gateway", "172.26.0.3"))),
)


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _mapping(value, message):
    _require(type(value) is dict, message)
    return value


def _attachments(service):
    networks = service.get("networks", {})
    if type(networks) is list:
        _require(all(type(key) is str for key in networks), "Invalid service network list.")
        _require(len(networks) == len(set(networks)), "Duplicate service network attachment.")
        return dict.fromkeys(networks)
    return _mapping(networks, "Invalid service network attachments.")


def _private_network_names(networks, expected, required):
    logical_names = {}
    for physical in expected:
        candidates = []
        for key, declaration in networks.items():
            _require(type(key) is str, "Invalid Compose network key.")
            declaration = {} if declaration is None else _mapping(declaration, "Invalid network declaration.")
            if key == physical:
                _require(declaration.get("name", physical) == physical,
                         "Private physical network key has a mismatched declared name.")
                _require(declaration.get("name") == physical or declaration.get("external") is True,
                         "An unnamed private physical network key requires external: true.")
            if key == physical or declaration.get("name") == physical:
                candidates.append(key)
        _require(len(candidates) == 1 if physical in required else len(candidates) <= 1,
                 "Private network declaration is absent or ambiguous: " + physical)
        if candidates:
            logical_names[physical] = candidates[0]
    return logical_names


def validate_live_private_network_reservations(inspections):
    """Prove all six live reservations and return their detached fixed mapping.

    This evidence-only API accepts no Compose configuration and invents none.
    It uses the same identity, completeness and explicit-IPAM checks as the
    strict full-project preservation API.
    """
    _require(type(inspections) in (list, tuple) and len(inspections) <= 64,
             "A bounded container inspection list is required.")
    expected = {physical: dict(members) for physical, members in _RESERVATIONS}
    required = {(physical, service) for physical, members in expected.items() for service in members}
    observed, identities, addresses = set(), set(), set()
    for row in inspections:
        row = _mapping(row, "Invalid container inspection.")
        settings = _mapping(row.get("NetworkSettings"), "Container network inspection is required.")
        live = _mapping(settings.get("Networks"), "Container network endpoints are required.")
        selected = set(live).intersection(expected)
        if not selected:
            continue
        labels = _mapping(_mapping(row.get("Config"), "Container identity is required.").get("Labels"),
                          "Container Compose labels are required.")
        service = labels.get("com.docker.compose.service")
        _require(type(service) is str and labels.get("com.docker.compose.project") == _PROJECT,
                 "Private participant has a wrong Compose identity.")
        _require(service not in identities, "Duplicate private container identity.")
        identities.add(service)
        for physical in selected:
            _require(service in expected[physical], "Unexpected live private participant: " + service)
            endpoint = _mapping(live[physical], "Private endpoint inspection is required.")
            ipam = _mapping(endpoint.get("IPAMConfig"), "An explicit live IPAM reservation is required.")
            address = ipam.get("IPv4Address")
            _require(type(address) is str and address, "An explicit live IPv4 reservation is required.")
            _require((physical, address) not in addresses, "Duplicate private endpoint address.")
            addresses.add((physical, address))
            _require(address == expected[physical][service], "Live private reservation address differs: " + service)
            _require(not endpoint.get("IPAddress") or endpoint["IPAddress"] == address,
                     "Current private endpoint address differs from its explicit reservation.")
            observed.add((physical, service))
    _require(observed == required, "An expected explicit private endpoint reservation is absent.")
    return expected


def preserve_private_network_reservations(config, inspections):
    """Return a detached Compose object retaining the six fixed reservations.

    ``inspections`` is a list/tuple of Docker container-inspection dictionaries.
    Every private participant must have the exact Compose project/service labels
    and explicit ``NetworkSettings.Networks[physical].IPAMConfig.IPv4Address``.
    Both inputs remain unchanged. Missing or conflicting evidence raises ValueError.
    Unrelated inspections and network configuration confer no reservation authority.
    """
    _mapping(config, "A Compose configuration object is required.")
    _require(type(inspections) in (list, tuple) and len(inspections) <= 64,
             "A bounded container inspection list is required.")
    result = deepcopy(config)
    networks = _mapping(result.get("networks"), "Explicit private network declarations are required.")
    services = _mapping(result.get("services"), "Compose services are required.")
    expected = {physical: dict(members) for physical, members in _RESERVATIONS}
    logical_names = _private_network_names(networks, expected, set(expected))

    configured = set()
    for service, definition in services.items():
        _require(type(service) is str, "Invalid Compose service key.")
        definition = _mapping(definition, "Invalid Compose service definition.")
        attachments = _attachments(definition)
        for physical, members in expected.items():
            logical = logical_names[physical]
            _require(physical == logical or physical not in attachments,
                     "Unexpected undeclared physical private network attachment.")
            if logical not in attachments:
                continue
            _require(service in members, "Unexpected private network participant: " + service)
            attachment = attachments[logical]
            attachment = {} if attachment is None else _mapping(attachment, "Invalid private network options.")
            address = members[service]
            _require("ipv4_address" not in attachment or attachment["ipv4_address"] == address,
                     "Configured private address differs: " + service)
            attachment["ipv4_address"] = address
            attachments[logical] = attachment
            definition["networks"] = attachments
            configured.add((physical, service))
    required = {(physical, service) for physical, members in expected.items() for service in members}
    _require(configured == required, "An expected private service or attachment is absent.")

    validate_live_private_network_reservations(inspections)
    return result


def preserve_selected_private_network_reservations(config, inspections, selected_services):
    """Preserve only selected existing definitions after proving all six endpoints.

    A service-specific Compose file need declare only networks its selected
    services actually use. No network or service definition is synthesized;
    unselected definitions and unrelated options remain detached and unchanged.
    """
    expected = validate_live_private_network_reservations(inspections)
    _mapping(config, "A Compose configuration object is required.")
    known_services = {service for members in expected.values() for service in members}
    _require(type(selected_services) in (list, tuple) and 0 < len(selected_services) <= len(known_services),
             "A nonempty bounded selected service list is required.")
    _require(all(type(service) is str and service in known_services for service in selected_services),
             "Unknown selected private service.")
    _require(len(set(selected_services)) == len(selected_services), "Duplicate selected private service.")
    result = deepcopy(config)
    networks = _mapping(result.get("networks"), "Explicit private network declarations are required.")
    services = _mapping(result.get("services"), "Compose services are required.")
    required = {physical for physical, members in expected.items()
                if any(service in members for service in selected_services)}
    logical_names = _private_network_names(networks, expected, required)
    for service in selected_services:
        _require(service in services, "A selected service definition is absent.")
        definition = _mapping(services[service], "Invalid Compose service definition.")
        attachments = _attachments(definition)
        for physical, members in expected.items():
            logical = logical_names.get(physical)
            _require(physical == logical or physical not in attachments,
                     "Unexpected undeclared physical private network attachment.")
            if service in members:
                _require(logical in attachments, "A selected private network attachment is absent.")
            if logical not in attachments:
                continue
            _require(service in members, "Unexpected selected private network participant: " + service)
            attachment = attachments[logical]
            attachment = {} if attachment is None else _mapping(attachment, "Invalid private network options.")
            address = members[service]
            _require("ipv4_address" not in attachment or attachment["ipv4_address"] == address,
                     "Configured private address differs: " + service)
            attachment["ipv4_address"] = address
            attachments[logical] = attachment
        definition["networks"] = attachments
    return result
