import test from 'node:test';
import assert from 'node:assert/strict';
import {assertReleaseImage} from '../../scripts/funded-release.mjs';
const release={image:'sha256:'+'1'.repeat(64),revision:'2'.repeat(40)};
const image=mediaType=>({Id:release.image,Descriptor:{mediaType},Config:{Labels:{'org.opencontainers.image.revision':release.revision},Env:['FUNDED_BUILD_ID='+release.revision]}});
test('release accepts exact single-platform OCI and Docker image manifests',()=>{
 for(const mediaType of ['application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json'])assert.doesNotThrow(()=>assertReleaseImage(image(mediaType),release));
});
test('matching labels cannot admit an image index whose platform archive restores another identity',()=>{
 for(const mediaType of ['application/vnd.oci.image.index.v1+json','application/vnd.docker.distribution.manifest.list.v2+json'])assert.throws(()=>assertReleaseImage(image(mediaType),release),/single-platform image manifest/);
});
test('manifest identity checks retain the exact image, source label and build environment requirements',()=>{
 for(const change of [row=>{row.Id='sha256:'+'3'.repeat(64);},row=>{row.Config.Labels['org.opencontainers.image.revision']='4'.repeat(40);},row=>{row.Config.Env=['FUNDED_BUILD_ID='+'4'.repeat(40)];}]){const row=image('application/vnd.oci.image.manifest.v1+json');change(row);assert.throws(()=>assertReleaseImage(row,release),/identity does not match/);}
});
