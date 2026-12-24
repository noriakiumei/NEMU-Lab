import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const R = pathToFileURL(path.join(root, "app/node_modules/three")).href + "/";
const three = await import(R+"build/three.module.js");
globalThis.self=globalThis; three.TextureLoader.prototype.load=function(){return new three.Texture();};
const { FBXLoader } = await import(R+"examples/jsm/loaders/FBXLoader.js");
const buf = fs.readFileSync(process.argv[2]);
const asset = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset+buf.byteLength), "");
const clip = asset.animations[0];
const names = new Set(clip.tracks.map(t=>t.name.split(".")[0]));
const nodes = {}; asset.traverse(o=>{ if(names.has(o.name) && !nodes[o.name]) nodes[o.name]=o; });
// parents for structure
const parents = {}; for (const [n,o] of Object.entries(nodes)) { let p=o.parent; while(p && !nodes[p.name]) p=p.parent; parents[n]=p?p.name:null; }
const mixer = new three.AnimationMixer(asset); const act = mixer.clipAction(clip); act.play();
const fps=30, N=Math.round(clip.duration*fps)+1;
const out={fps, N, parents, pos:{}, quat:{}};
for (const n in nodes){out.pos[n]=[];out.quat[n]=[];}
const v=new three.Vector3(), q=new three.Quaternion();
for(let i=0;i<N;i++){ mixer.setTime(Math.min(i/fps, clip.duration)); asset.updateMatrixWorld(true);
  for(const [n,o] of Object.entries(nodes)){ o.getWorldPosition(v); o.getWorldQuaternion(q); out.pos[n].push(v.x,v.y,v.z); out.quat[n].push(q.x,q.y,q.z,q.w);} }
fs.writeFileSync(process.argv[3], JSON.stringify(out));
console.log(N, Object.keys(nodes).length);
