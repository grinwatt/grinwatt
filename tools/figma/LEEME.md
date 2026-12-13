# Pantalla actual de GrinWatt en Figma

Herramientas para pasar a Figma las pantallas de la extensión tal como se ven hoy en Chrome,
con auto layout, capas con nombre y la tipografía que Chrome usa de verdad en ese ordenador.

1. Servir la demo (usa el mismo `content.js` y `overlay.css` que la extensión):
   `cd docs && python3 -m http.server 8765`
2. Capturar las 22 pantallas (barras: con ruta, sin ratón, libre, sin conectar, con entreno, entreno y ruta, a 1280 y 1728 px; aviso al cerrar con la X; ajustes; menú «Más»; bibliotecas; resumen y guía de inicio):
   `node tools/figma/capturar.mjs /ruta/salida`
   Guarda un JSON y un PNG de referencia por pantalla, y dice qué tipografías ha usado Chrome.
3. Servir la captura para Figma (con CORS): `node tools/figma/servir.mjs /ruta/salida 9232`
4. En Figma, con el plugin Desktop Bridge de figma-console abierto, en `figma_execute`
   (una o pocas pantallas por llamada, con timeout alto):

   ```js
   const base = 'http://localhost:9232/';
   eval(await (await fetch(base + 'construir.js')).text());
   return await GW_CONSTRUIR(base, { archivos: ['01-barra-con-ruta'] });
   ```

   Crea (o reutiliza) la sección «GrinWatt · Pantalla actual (13 dic 2026)» a la derecha de todo
   lo que hay en la página «GrinWatt», sin tocar las secciones antiguas. Si se vuelve a lanzar una
   pantalla, sustituye solo esa. El nombre de la sección se cambia con `{ seccion: '…' }`.
