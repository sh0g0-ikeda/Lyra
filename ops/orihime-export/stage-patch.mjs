import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const source=process.env.EXPORT_SOURCE_COMMIT;
if(!/^[a-f0-9]{40}$/u.test(source??''))throw Error('Exact source commit required');
const modules=JSON.parse(fs.readFileSync(new URL('./modules.json',import.meta.url),'utf8'));
const output='artifacts/orihime-export-patch';
if(fs.existsSync(output))throw Error('Artifact target already exists');
const manifest={source,modules:[]};
for(const relative of modules){
  if(!/^dist\/src\/[A-Za-z/]+\.js$/u.test(relative))throw Error('Invalid module path');
  const bytes=fs.readFileSync(relative),target=path.join(output,relative);
  fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes);
  manifest.modules.push({path:relative,sha256:createHash('sha256').update(bytes).digest('hex')});
}
const proof=fs.readFileSync(new URL('./runtime-proof.mjs',import.meta.url));
fs.writeFileSync(path.join(output,'runtime-proof.mjs'),proof);
manifest.runtimeProofSha256=createHash('sha256').update(proof).digest('hex');
fs.writeFileSync(path.join(output,'source-commit.txt'),source+'\n');
fs.writeFileSync(path.join(output,'patch-artifact.json'),JSON.stringify(manifest,null,2));
console.log(JSON.stringify({source,moduleCount:manifest.modules.length}));
