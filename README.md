# Escaparate Digital Nueva Granada (TV)

Reproductor para la televisión del escaparate de Inmobiliaria Nueva Granada, publicado en GitHub Pages.

- `site/`: reproductor (HTML/CSS/JS ES5 para Samsung Tizen 2018). Rutas relativas.
- `data/config.json`: promo, marca y destacado temporal.
- `sync.py`: lee el buscador público de inmobiliariasdegranada.com (2 s entre páginas, UA identificable).
  Una vivienda solo se da de baja tras faltar en 2 recorridos completos y no existir su ficha.
  Si el sync falla, se mantienen los últimos datos válidos.
- `build_site.py`: construye `_site/` con solo el reproductor y los datos de la TV, y audita que no haya
  agencia, panel ni secretos. También desactiva el destacado tras su fecha de caducidad.
- Rama `estado`: estado mínimo del sync (sin nombre de agencia), un único commit que se reemplaza en cada ejecución.
- `.github/workflows/escaparate.yml`: cada hora (minuto 17) y manual; sync, estado, build y despliegue en Pages.

La TV no inicia sesión. La ficha siempre dice "Infórmate en Inmobiliaria Nueva Granada".
