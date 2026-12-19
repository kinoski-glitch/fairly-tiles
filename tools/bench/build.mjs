// Bundles the crypto core into one self-contained measuring page: dist/bench.html
// REF=path/to/ref.json embeds reference numbers measured elsewhere.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const out = await build({ entryPoints: [path.join(here, 'main.js')], bundle: true, format: 'iife', minify: true, write: false, target: 'es2020', legalComments: 'inline' });
const js = out.outputFiles[0].text;
if (js.includes('</script')) throw new Error('bundle contains </script');
const ref = process.env.REF ? fs.readFileSync(process.env.REF, 'utf8').trim() : 'null';
const html = fs.readFileSync(path.join(here, 'page.html'), 'utf8').replace('/*REF*/null', ref).replace('/*BUNDLE*/', () => js);
fs.mkdirSync(path.join(here, 'dist'), { recursive: true });
fs.writeFileSync(path.join(here, 'dist', 'bench.html'), html);
console.log('bundle', (js.length / 1024).toFixed(1), 'KB; page', (html.length / 1024).toFixed(1), 'KB');
