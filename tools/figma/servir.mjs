// Sirve la carpeta de la captura y construir.js con CORS para que el plugin de Figma los pueda leer.
// Uso: node tools/figma/servir.mjs <carpeta de la captura> [puerto=9232]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
const DIR = process.argv[2] || 'figma-captura';
const PORT = Number(process.argv[3] || 9232);
const AQUI = dirname(fileURLToPath(import.meta.url));
createServer(async (req, res) => {
  const name = basename(decodeURIComponent(req.url.split('?')[0])) || 'indice.json';
  const file = name === 'construir.js' ? join(AQUI, name) : join(DIR, name);
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/json; charset=utf-8' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Access-Control-Allow-Origin': '*' }); res.end('no encontrado');
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Sirviendo ${DIR} en http://localhost:${PORT}/`));
