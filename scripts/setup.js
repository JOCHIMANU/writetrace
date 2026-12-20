// Prepara vendor/ (detector de manos) después de "npm install". No se sube a GitHub.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const lib = path.join(root, 'node_modules', '@mediapipe', 'tasks-vision');
const vendor = path.join(root, 'vendor');
const model = path.join(vendor, 'hand_landmarker.task');
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

(async () => {
  fs.cpSync(path.join(lib, 'wasm'), path.join(vendor, 'wasm'), { recursive: true });
  fs.copyFileSync(path.join(lib, 'vision_bundle.mjs'), path.join(vendor, 'vision_bundle.mjs'));
  if (fs.existsSync(model)) return;
  console.log('Descargando el modelo de manos (8 MB)...');
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error('No se pudo descargar el modelo: ' + res.status);
  fs.writeFileSync(model, Buffer.from(await res.arrayBuffer()));
})().catch(err => { console.error(err.message); process.exit(1); });
