# Portal privado de viajes · instalación en el libro actual

El portal de reservas reutiliza el libro de Google Sheets y la implementación de Apps Script del panel de reservas. Las valoraciones usan otro spreadsheet y otro proyecto/despliegue de Apps Script; no se mezclan con los datos de las reservas. El libro de reservas conserva la pestaña `Reservas`, crea una pestaña `Viaje_<id>` para cada reserva y crea `Reuniones` al abrir por primera vez la agenda del panel. Los catálogos compartidos se guardan en las pestañas ocultas `_CatalogoCiudades` y `_CatalogoActividades`; al actualizar el panel, los catálogos locales existentes se incorporan al servidor. Las solicitudes nuevas del formulario de `index.html` se escriben directamente en `Reservas`; su duración se introduce en días contando los vuelos de ida y vuelta, y el backend calcula la fecha fin al recibir la solicitud. Las respuestas históricas de Google Forms se pueden importar si su hoja de respuestas está en este mismo libro. Las reservas existentes reciben su pestaña cuando el panel vuelve a cargarlas; las nuevas la crean al guardarse.

## Qué archivo usar

`portal-backend.gs` es el código completo del backend de reservas con el portal integrado. Sustituye el código del proyecto Apps Script vinculado al spreadsheet de reservas. No lo pegues en el proyecto de valoraciones ni lo vincules a su spreadsheet.

`portal-config.js` mantiene dos URLs independientes: `defaultApiUrl` para el Apps Script de reservas y `reviewsApiUrl` para el Apps Script vinculado al spreadsheet de valoraciones. Al actualizar un despliegue, cambia únicamente la URL correspondiente.

El backend de valoraciones se instala por separado: copia `reviews-backend.gs` al proyecto Apps Script vinculado al spreadsheet de valoraciones, configura allí `REVIEW_ADMIN_TOKEN` con el mismo valor que `PORTAL_ADMIN_TOKEN` y despliega ese proyecto como aplicación web. En la primera pestaña de ese spreadsheet, la fila 1 debe empezar con estos encabezados exactos en A1:D1: `Nombre | Valoración | Puntuación | Aprobado`; el backend añade `Foto`, `ID` y `Fecha` al final. Antes de recibir fotos, ejecuta `setupReviewsBackend` una vez desde el editor de Apps Script y autoriza el acceso a Drive. El panel envía la clave que guardas como `sol_key` en el almacenamiento local del navegador. Si la cambias y sigue fallando, elimina `sol_key` del almacenamiento local y vuelve a iniciar sesión. No reemplaces ni cambies el despliegue de reservas para actualizar las valoraciones.

## Activarlo

1. Abre el Google Sheets que contiene la pestaña `Reservas` y que está vinculado al proyecto de Apps Script.
2. Ve a **Extensiones → Apps Script**. Haz una copia del código actual por si quieres volver atrás y reemplaza el código del archivo del panel por el contenido completo de `portal-backend.gs`.
3. En **Configuración del proyecto → Propiedades de la secuencia de comandos**, configura `PORTAL_ADMIN_TOKEN` con una clave nueva, larga y aleatoria. No la guardes en el código ni en el repositorio. Usa esa misma clave en `REVIEW_ADMIN_TOKEN` en el proyecto Apps Script de valoraciones y en el inicio de sesión del panel.
4. Configura `YOUTUBE_API_KEY` como propiedad de secuencia de comandos. Crea una clave nueva en Google Cloud, restríngela a **YouTube Data API v3** y establece cuotas adecuadas. La clave anterior estuvo publicada en el código: revócala. Los vídeos siguen cargándose a través del backend, que almacena la respuesta en caché durante una hora.
5. Guarda. En el selector de funciones, ejecuta `setupPortalBackend` una vez y acepta los permisos. Crea una carpeta privada en Drive para las fotos de los portales; los datos del viaje y las reuniones se guardan en pestañas de ese libro.
6. En Apps Script, abre **Implementar → Gestionar implementaciones**, edita la aplicación web que corresponde a la URL fija, elige **Nueva versión** y pulsa **Implementar**. Mantén esa URL para que el administrador y los enlaces existentes sigan funcionando. Después de desplegar, abre el panel al menos una vez en el navegador que todavía tenga los catálogos locales; así se copian al almacenamiento compartido.
7. Sube al sitio los archivos `index.html`, `admin.html`, `viaje.html`, `portal-admin.js`, `portal-page.js`, `portal-config.js`, `site-images.js` y la carpeta `data`. Incluye siempre `img/logo-sol-travel.png` y los iconos de la PWA. Las fotos del sitio **ya no se suben al hosting**: viven en Google Drive (sección siguiente). Deben conservar la misma estructura de carpetas junto a `admin.html` y servirse por HTTPS.

Para activar la aplicación web progresiva (PWA), sube también `manifest.webmanifest`, `sw.js`, `sw-register.js` y los archivos `img/icon-192.png`, `img/icon-512.png` y `img/icon-maskable-512.png`. El hosting debe servir el sitio por HTTPS y con los mismos tipos MIME para JSON, JavaScript e imágenes. Después de la primera visita, aparecerá la opción de descargar la aplicación desde el navegador o mediante el botón «Descargar aplicación».

Hay dos instalaciones independientes: `manifest.webmanifest` usa `/index.html` como `start_url` e `id`, con `scope: "/"`; `manifest-admin.webmanifest` usa `/admin.html` como `start_url`, `scope` e `id`. Instala el sitio público desde `/` o `/index.html` y el panel desde `/admin.html`. El Service Worker comparte el mismo script, pero separa las cachés pública y administrativa y no cambia la autenticación del panel. No se modifica ninguna ruta ni se añade un botón de instalación flotante; el navegador muestra su opción nativa.

La clave administrativa se valida contra `PORTAL_ADMIN_TOKEN` en las propiedades del proyecto Apps Script de reservas. El código del backend ya no contiene la clave; el panel la guarda en el navegador y nunca la incluye en el enlace del cliente. No publiques los valores de propiedades, claves ni tokens.

## Uso diario

1. Entra al panel y pulsa **Actualizar**. Se crearán las pestañas `Viaje_<id>` que falten para las reservas existentes.
2. Abre una reserva y completa ciudades, actividades, traslados, vuelos y hoteles. En vuelos y hoteles, asigna el mismo campo **Grupo** a los elementos que deban mostrarse juntos como una opción (por ejemplo, varios tramos de una ruta o varios alojamientos del viaje). Los elementos sin grupo aparecen cada uno como una opción independiente.
3. Al crear una reserva nueva, se genera su portal privado en borrador. Pulsa **Publicar portal** al tener el itinerario listo.
4. Copia el enlace y la contraseña que muestra el panel. La contraseña sencilla se forma con el nombre de pila del cliente y la fecha de inicio del viaje, por ejemplo `ana15082027`. Si la necesitas otra vez, pulsa **Recuperar contraseña**.
5. Los cambios de una reserva publicada se sincronizan automáticamente. **Revocar acceso** invalida el portal.
6. Al eliminar una reserva desde su ficha, se elimina su fila de `Reservas` y su pestaña `Viaje_<id>`. Si procede de una solicitud web, una pestaña oculta conserva una huella SHA-256 para evitar que vuelva a importarse.

## Fotos del sitio en Google Drive

Todas las fotos del sitio (carrusel de portada, mapa de Japón y «Sobre nosotros») se leen de una única carpeta de Drive. Las de los catálogos y los itinerarios siguen en su carpeta privada, y las de valoraciones en la suya.

1. En el Apps Script de **reservas**, vuelve a desplegar la última versión (paso 6) y ejecuta una vez `setupSiteAssets`. Autoriza Drive si lo pide. Crea esta jerarquía, con estos nombres exactos, y comparte la carpeta raíz como «cualquiera con el enlace puede ver»:

```text
Sol & Travel - Recursos web/
├── portada/            fotos del carrusel, por orden de nombre: 01.jpg, 02.jpg, 03.png…
├── equipo/             base, ana, alex  (cualquier extensión: base.png, ana.png, alex.png)
└── mapa/
    ├── sapporo/   ├── tokio/    ├── kanazawa/  ├── kioto/
    └── osaka/     ├── nara/     ├── hiroshima/ └── fukuoka/     fotos de cada ciudad (hasta 9)
```

2. Sube las fotos a cada subcarpeta. El paquete `Sol & Travel - Recursos web` incluye las fotos que antes estaban en el repositorio ya colocadas.
3. **Administradores:** comparte la carpeta raíz con su cuenta de Google como **Editor**. Para añadir una foto al mapa de Japón del `index`, basta con subirla a `mapa/<ciudad>/` en Drive; no hay que tocar código ni volver a desplegar.
4. Los cambios aparecen en un máximo de 5 minutos en el servidor (caché) y 10 en el navegador. Si quieres verlos al instante, ejecuta `limpiarCacheImagenesSitio` en Apps Script.

Notas: solo se leen imágenes JPG, PNG, WebP y GIF; el nombre de las subcarpetas no distingue mayúsculas ni tildes; para una ciudad nueva en el mapa hay que añadirla también en `CITY_DATA` de `index.html` y en `SITE_ASSETS_CITIES` del backend. El logo y los iconos de la PWA se quedan en `img/` porque el navegador exige que el manifiesto los sirva desde el propio dominio.

## Agenda de reuniones

En el panel, pulsa **Agenda de reuniones**, selecciona un día y añade el título, la hora y, si quieres, el cliente y las notas. Las reuniones se guardan en la pestaña `Reuniones` del mismo libro de Google Sheets, por lo que están disponibles al abrir el panel desde otro dispositivo. Se pueden editar y eliminar desde el calendario.

La página incluye el mapa de Japón con fichas de ciudad al pasar el cursor sobre sus marcadores, mapas por día, actividades con fotos e información, traslados y tarjetas de vuelos y hoteles. En las reservas, los elementos con el mismo grupo se muestran juntos y se pueden filtrar por opción. Usa las imágenes guardadas en las fichas; no descarga imágenes automáticamente de Google Maps. Si la página muestra un error, ahora indicará la causa, como contraseña incorrecta, portal aún sin publicar o Apps Script pendiente de actualizar.

Las copias de las reservas se guardan en las pestañas `Viaje_<id>`. El JSON del itinerario publicado se divide en celdas dentro de esa misma pestaña para evitar el límite por celda de Google Sheets. Las imágenes de los catálogos y las incorporadas al publicar se almacenan en la carpeta privada de Drive; las del itinerario se sirven después de verificar la contraseña.

## Mapas

Cada ciudad del itinerario guarda en su pestaña `Viaje_<id>` los datos de su mapa: proveedor, centro geográfico y nivel de zoom. La web usa esa ficha para centrar el mapa de cada día y colocar encima las actividades. Las teselas se cargan al abrir la página, con atribución visible; no se copia un mapa raster completo a Sheets.

Se usa Leaflet con teselas de OpenStreetMap. El alojamiento debe permitir el encabezado `Referer`. El servidor comunitario ofrece disponibilidad de mejor esfuerzo; para más tráfico comercial, puedes cambiar `tilesUrl` en `portal-config.js` por un proveedor con una cuota y nivel de servicio adecuados. Consulta la [política de uso de teselas](https://operations.osmfoundation.org/policies/tiles/).

## Comprobación manual

- Crea o abre una reserva y confirma que exista su pestaña `Viaje_<id>`.
- Publica un viaje con fechas, dos ciudades, una actividad con foto y coordenadas, un traslado y una reserva.
- Abre el enlace en una ventana privada, verifica que pida contraseña y que la correcta muestre el itinerario.
- Cambia un dato de la reserva, vuelve a abrir el portal y comprueba la actualización. Revoca el acceso y confirma que ya no permite entrar.
