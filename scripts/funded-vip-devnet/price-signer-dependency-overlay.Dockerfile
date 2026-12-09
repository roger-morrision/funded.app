ARG PATCH_IMAGE
ARG BASE_IMAGE
FROM ${PATCH_IMAGE} AS patched
FROM ${BASE_IMAGE}
USER root
COPY --from=patched --chown=node:node /app/node_modules/ws /app/node_modules/ws
COPY --from=patched --chown=node:node /app/node_modules/jayson/node_modules/ws /app/node_modules/jayson/node_modules/ws
COPY --from=patched /app/package-lock.json /tmp/reviewed-dependency-lock.json
ARG RELEASE_REVISION
ARG BASE_IMAGE
RUN node --input-type=module -e 'import fs from "node:fs"; import assert from "node:assert/strict"; const p=JSON.parse(fs.readFileSync("package.json")); const old=JSON.parse(fs.readFileSync("package-lock.json")); const patched=JSON.parse(fs.readFileSync("/tmp/reviewed-dependency-lock.json")); assert.equal(p.dependencies.ws,"8.22.1"); assert.equal(patched.packages["node_modules/ws"].version,"8.23.1"); assert.equal(patched.packages["node_modules/jayson/node_modules/ws"].version,"7.5.14"); p.dependencies.ws="8.23.1"; old.packages[""].dependencies.ws="8.23.1"; for(const path of ["node_modules/ws","node_modules/jayson/node_modules/ws"]){ assert(old.packages[path]); for(const field of ["version","resolved","integrity"]) old.packages[path][field]=patched.packages[path][field]; } fs.writeFileSync("package.json",JSON.stringify(p,null,2)+"\n"); fs.writeFileSync("package-lock.json",JSON.stringify(old,null,2)+"\n"); fs.unlinkSync("/tmp/reviewed-dependency-lock.json");'
LABEL vip.funded.dependency-overlay.revision=$RELEASE_REVISION \
      vip.funded.dependency-overlay.base=$BASE_IMAGE
USER node
