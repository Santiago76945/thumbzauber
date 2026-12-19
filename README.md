# ThumbZauber

Editor de miniaturas para YouTube por capas, 100% en el navegador.

1. **Fondo** (obligatorio) · 2. **Sujeto** (opcional) · 3. **Marco** degradado · 4. **Logo** (opcional) · 5. **En vivo** (opcional: indicador LIVE estilo TK o pastilla roja) · 6. **Texto** (opcional, Cooper Black, máx. 25% de alto, una sola línea)

- Mover: arrastrar · Escalar: esquinas o rueda del mouse (siempre manteniendo proporción)
- `Ctrl+V` pega una imagen en la capa seleccionada · `Ctrl+Z / Ctrl+Y` deshacer/rehacer · `Ctrl+S` guardar proyecto
- Proyecto editable: archivo `.thumbz` (JSON con las imágenes incrustadas)
- Exporta PNG o JPG en 1280×720 o 1920×1080
- Autosave en IndexedDB; logo, fuente y preferencias del marco quedan guardados en el navegador

Sitio estático sin build: Netlify publica la raíz del repo en cada push a `main`.
