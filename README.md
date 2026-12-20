# WriteTrace

App de escritorio que sigue la parte de arriba de un lapicero en un vídeo o en una cámara en directo
y dibuja la trayectoria estimada de lo que se escribe.

- Abre vídeos (MP4, WebM, MOV, MKV…) o conéctate a una cámara encendida
- Un clic en el extremo del lapicero y la app lo sigue
- Zoom automático sobre la zona del lapicero
- Paneles "Motion trace" (últimos 2 segundos) y "Estimated writing" (trayectoria completa)
- Exporta la trayectoria a PNG o CSV
- Funciona sin internet

## Instalar

Necesitas [Node.js](https://nodejs.org).

```
npm install
npm start
```

Para crear el ejecutable de Windows (queda en `dist/`):

```
npm run dist
```

O descarga el `.exe` ya hecho desde [Releases](../../releases) y ábrelo con doble clic.

## Cómo se usa

- **Abrir vídeo…** o arrastra un archivo sobre la ventana. También **Conectar cámara**.
- **Clic en el extremo de arriba del lapicero:** aparece una línea turquesa sobre el lapicero y un punto en su extremo.
- **Zoom:** acerca la vista al lapicero (casilla para quitarlo). **Espejo** voltea la imagen.
- **Limpiar (C)** borra el trazo; `Espacio` reproduce o pausa.
- Modo "Mano (experimental)": sigue la mano en vez del lapicero.

El seguimiento es por la forma del lapicero, no por un detector entrenado: funciona mejor con buen contraste
entre el lapicero y el fondo. Dibuja el trazo, no reconoce el texto.

## Estructura

```
main.js        ventana de la app (Electron)
src/           interfaz y seguimiento
scripts/       prepara el detector de manos (MediaPipe)
```
