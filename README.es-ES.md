# FRP Tunnel Manager

[简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en-US.md) · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md) · [Español](README.es-ES.md)

Pon el cliente [frp](https://github.com/fatedier/frp) dentro de una interfaz gráfica: cada túnel es un proyecto, y la configuración por plantillas, el alojamiento como servicio del sistema, el estado real de ejecución y los registros, la gestión de versiones y las herramientas de diagnóstico se resuelven en una sola ventana. Construido con Tauri 2 + Vue 3, compatible con Windows / macOS / Linux, instalador de unos 3 MB y configuración portable que se guarda junto al directorio del programa.

![Interfaz principal · Oscuro](screenshots/overview-dark.png)

## Índice

- [Características](#características)
- [Capturas de pantalla](#capturas-de-pantalla)
- [Descarga e instalación](#descarga-e-instalación)
- [Inicio rápido](#inicio-rápido)
- [Plantillas de proyecto](#plantillas-de-proyecto)
- [Estados de ejecución](#estados-de-ejecución)
- [Funciones avanzadas](#funciones-avanzadas)
- [Datos y portabilidad](#datos-y-portabilidad)
- [Compilar desde el código fuente](#compilar-desde-el-código-fuente)
- [Proceso de publicación](#proceso-de-publicación)
- [Preguntas frecuentes](#preguntas-frecuentes)
- [Licencia](#licencia)

## Características

### Gestión por proyectos

- Cada túnel es un proyecto independiente, con su propio `frpc.toml`, registro de ejecución, estado de ejecución y versión de frp.
- La lista de la izquierda permite buscar (nombre del proyecto, nombre del proxy, plantilla, dirección del servidor) y filtrar por estado; en la parte superior se cuentan los proyectos en ejecución / detenidos / con error.
- Menú contextual: iniciar, detener, reiniciar, renombrar, duplicar proyecto, copiar la dirección de conexión, abrir en el explorador de archivos, ver registros, exportar la configuración del proyecto, eliminar / quitar proyecto.
- Antes de iniciar se comprueban automáticamente la ocupación del puerto local y los conflictos de puerto público y de nombre de proxy entre proyectos, e indica directamente qué proyecto los provoca.

### Configuración y plantillas

- 9 plantillas listas para usar: escritorio remoto, frontend Vite, SSH, sitio HTTP, base de datos, recurso compartido SMB, juego en red (UDP), stcp punto a punto y proyecto en blanco.
- Doble vista de configuración: se alterna entre formulario y `frpc.toml` original en cualquier momento; el modo original valida la sintaxis TOML antes de guardar y, si algo se estropea, hay una copia de seguridad para revertir.
- Antes de cada inicio del servicio se guarda automáticamente una instantánea de `frpc.toml`, se conservan las 20 más recientes y se puede cargar una versión anterior con un clic.
- Los campos de dominio personalizado, subdominio, cabecera Host, autenticación básica HTTP, claves stcp/xtcp, etc. se muestran dinámicamente según el tipo de proxy.
- El servidor y los parámetros de transporte admiten una sobrescritura independiente por proyecto; un mismo proyecto puede conectarse a otro frps.

### Ejecución y servicio

- Ejecución directa: el programa lanza un subproceso de `frpc` que se detiene al cerrar la aplicación; ideal para pruebas temporales.
- Servicio del sistema: servicio de Windows (SCM), LaunchAgent de macOS y unidad de usuario systemd de Linux; inicio automático al arrancar, reinicio automático tras un fallo y sin necesidad de instalar nssm.
- Estado real: se consultan el proceso, el servicio y la interfaz de administración de frpc para distinguir «En ejecución / Iniciando / Local detenido / Detenido / Error», sin dar por bueno un proyecto en el que frpc está levantado pero el túnel no está conectado.
- Aviso de desconexión: cuando el túnel termina de forma anómala se envía una notificación del sistema (con sonido opcional).

### Versiones e importación

- Repositorio de versiones de frp: obtiene la lista real de versiones desde GitHub Releases y permite descargar e instalar, establecer como predeterminada y eliminar con un clic; la descarga admite prefijos de espejo y proxy HTTP.
- Importar paquete sin conexión: elige un ejecutable `frpc` ya presente en el equipo y copiarlo al repositorio de versiones equivale a instalarlo; si en el mismo directorio hay un `frpc.toml`, también se importa.
- Importar proyecto: los proyectos importados desde archivos externos se marcan como «Importado externamente»; en la configuración aparece una fila independiente «Importado externamente · N proyectos referenciados» y se pueden adoptar como versión del sistema con un clic (descargando antes la versión correspondiente si es necesario).
- Escanear el equipo: escanea todo el disco en busca de `frpc.toml` (incluida la unidad C, máximo 10 segundos); permite seleccionar los que se importan o elegir una carpeta manualmente; la entrada está en el estado vacío de la barra lateral, el estado vacío del detalle, la guía para principiantes y el diálogo de nuevo proyecto.
- Procesos externos: los proyectos cuyo túnel ya está siendo ejecutado por otro proceso frpc se detectan automáticamente y se muestran como «Proceso externo», para evitar iniciarlos dos veces o detenerlos por error.

### Diagnóstico y monitoreo

- Diagnóstico en ocho pasos con un clic: sintaxis de la configuración, resolución DNS, accesibilidad del puerto del servidor, handshake TLS, validación del Token, servicio local, conflictos de puerto/nombre y estado del túnel; muestra si cada paso pasa o falla y cuánto tarda.
- Calidad de la conexión: por defecto muestra la curva real de latencia TCP de ida y vuelta hasta el servidor; tras indicar la dirección del panel en «Configuración → Panel de frps», muestra el tráfico de subida y bajada del día y la velocidad en tiempo real (datos de frps, sin inventar).
- Registros: filtrado por Todos / Advertencias / Errores / Información, búsqueda por palabra clave, copiar la vista actual, exportar y vaciar; 5 MB por archivo con rotación automática de 3 archivos.
- Detección de puertos: comprueba con un clic si un puerto local está ocupado e intenta indicar el proceso que lo ocupa; si dos proyectos repiten un puerto público se avisa al instante.
- Compartir conexión: los proyectos stcp / xtcp pueden generar directamente la configuración del visitante y mostrar un código QR para usarla al escanearlo.

### Interfaz y experiencia

- Tema oscuro / claro, con opción de seguir al sistema; el tamaño y la posición de la ventana se recuerdan automáticamente.
- Seis idiomas de interfaz: 简体中文、繁體中文、English、日本語、한국어、Español.
- Guía de inicio en tres pasos; la página de configuración reúne la gestión de versiones, servidores, optimización del transporte, directorio de datos, copias de seguridad de la configuración, notificaciones, panel de frps y apariencia.
- Optimización RDP (solo Windows): 12 directivas de grupo de escritorio remoto que se activan y desactivan con un clic y pueden restaurarse a «Sin configurar».

## Capturas de pantalla

| Interfaz principal · Oscuro | Interfaz principal · Claro |
|---|---|
| ![Interfaz principal · Oscuro](screenshots/overview-dark.png) | ![Interfaz principal · Claro](screenshots/overview-light.png) |

| Configuración · Oscuro | Configuración · Claro |
|---|---|
| ![Configuración · Oscuro](screenshots/settings-dark.png) | ![Configuración · Claro](screenshots/settings-light.png) |

## Descarga e instalación

Descarga el instalador de tu plataforma desde [Releases](https://github.com/q310550690/FRP-Tunnel-Manager/releases):

| Plataforma | Artefacto | Descripción |
|---|---|---|
| Windows | `*-setup.exe` / `*.msi` | Doble clic para instalar; se recomienda instalarlo en un directorio con permisos de escritura |
| macOS | `*_universal.dmg` | Universal para Intel y Apple Silicon; arrástralo a «Aplicaciones» |
| Linux | `.deb` / `.AppImage` | AppImage no requiere instalación: `chmod +x` y ejecutar directamente |

Requisitos del sistema:

- Windows 10 / 11 (runtime WebView2; incluido en Win11, en Win10 puede requerir instalación)
- macOS 11+ (Universal)
- Distribuciones de escritorio Linux x86_64 habituales
- frp debe ser **0.52 o posterior** (desde 0.52 la configuración pasó a TOML; el YAML de versiones anteriores no es compatible)

## Inicio rápido

1. Abre **Configuración → Versión de FRP**, elige una versión, pulsa «Instalar» y establécelo como predeterminada.
2. En **Configuración → Servidor global** introduce la dirección de frps, el puerto, el protocolo de transporte (TCP / KCP / QUIC / WS) y el Token; activa TLS si lo necesitas.
3. Pulsa **+** a la izquierda para crear un proyecto, elige una plantilla (por ejemplo «Escritorio remoto») y confirma el puerto local y el puerto público.
4. Pulsa **Iniciar** para ejecutarlo directamente, o **Instalar servicio** para que el sistema lo gestione e inicie con el equipo.
5. En la página de resumen puedes copiar la dirección de conexión, ver la curva de latencia y los eventos recientes; si algo falla, pulsa **Diagnóstico**.

## Plantillas de proyecto

| Plantilla | Protocolo | Uso típico | Puerto local predeterminado |
|---|---|---|---|
| Escritorio remoto | TCP | RDP de Windows | 3389 |
| Frontend Vite | TCP | Servidor de desarrollo local | 5173 |
| SSH | TCP | Terminal remota | 22 |
| Sitio HTTP | HTTP | Proxy inverso de dominio / subdominio | 80 |
| Base de datos | TCP | MySQL / PostgreSQL | 3306 |
| Recurso compartido SMB | TCP | Recursos compartidos de archivos de Windows | 445 |
| Juego en red | UDP | Minecraft y distintos servicios UDP | 25565 |
| stcp punto a punto | stcp | Acceso seguro sin exponer puertos públicos | 22 |
| Proyecto en blanco | TCP | Relleno manual | 22 |

La plantilla solo define los campos y comentarios iniciales; una vez creado, todos los parámetros se pueden modificar.

## Estados de ejecución

| Estado | Indicador | Significado |
|---|---|---|
| En ejecución | Verde | frpc está conectado al servidor y el puerto de destino del proxy local es accesible |
| Iniciando | Amarillo intermitente | El proceso frpc está activo, pero aún no se ha conectado al servidor |
| Local detenido | Amarillo fijo | El túnel está conectado, pero no hay ningún servicio escuchando en el puerto del proxy local, por lo que de momento no se puede acceder desde fuera |
| Detenido | Gris | El proceso o servicio no está en ejecución |
| Error | Rojo | Falló el inicio o terminó de forma anómala; el resumen muestra el último error real |
| Proceso externo | Etiqueta gris | El túnel de este proyecto lo ejecuta otro proceso frpc del equipo y este programa no puede iniciarlo ni detenerlo |

«Local detenido» se comprueba con una sonda TCP sobre `localIP:localPort`; UDP / SUDP no se puede determinar por TCP y se considera listo. El resultado de la sonda se cachea 3 segundos y, en cuanto el servicio local arranca, el estado pasa a verde automáticamente.

## Funciones avanzadas

- **TOML original**: en el bloque «frpc.toml generado», pulsa «TOML original» para editar y guardar directamente; la sintaxis se valida antes de guardar y, si falla, no se sobrescribe la configuración anterior.
- **Copias de seguridad históricas**: en la barra de título del área de configuración, «Copias de seguridad» permite ver y cargar las 20 instantáneas más recientes.
- **Diagnóstico con un clic**: «Diagnóstico» en la esquina superior derecha del resumen ofrece paso a paso si cada comprobación pasa o falla y cuánto tarda; útil para casos de «el túnel está levantado pero no se puede acceder».
- **Tráfico del panel de frps**: tras introducir en la configuración la dirección y la cuenta del panel, el resumen muestra la subida / bajada del día y la velocidad en tiempo real.
- **Configuración de visitante / código QR**: en la página de configuración de proyectos stcp y xtcp, «Generar configuración de visitante» permite indicar la dirección y el puerto de escucha para obtener la configuración visitor y un código QR.
- **Filtro de registros**: el área de registros admite filtrado por nivel, búsqueda por palabra clave, exportación y vaciado; un interruptor permite desplazarse automáticamente hasta el final.
- **Directivas RDP**: en Windows se ofrecen 12 directivas de grupo de escritorio remoto (autenticación a nivel de red, portapapeles, redirección de unidades, etc.).

## Datos y portabilidad

Todos los datos se guardan en el directorio del programa; basta con copiar la carpeta completa para migrar (en macOS, el directorio hermano de `.app`):

```text
<程序目录>/
├── frp-tunnel-manager.exe
├── config/
│   └── store.json            # 项目、服务器、外观与窗口状态
├── projects/
│   └── <项目 id>/
│       ├── frpc.toml         # 当前配置
│       ├── frpc.log          # 运行日志（5 MB × 3 轮转）
│       └── backups/          # 最近 20 份配置快照
└── versions/
    └── <版本>/frpc[.exe]     # 版本仓库
```

- No escribe en `%APPDATA%` / `~/Library`; desinstalar o migrar no deja un montón de archivos ocultos.
- Antes de una actualización dentro de la aplicación se copian `config/` y `projects/` a un directorio temporal del sistema; si al arrancar tras la instalación falta la configuración, se restaura automáticamente.
- Los proyectos importados externamente solo se quitan de la lista, sin borrar su `frpc.toml` original; pasan a gestionarse por este programa cuando se pulsa «Usar la versión de frp del sistema».
- Exportar configuración: con el botón derecho en un proyecto se exporta un único `.frptm`; la página de configuración permite exportar / importar toda la configuración en JSON.

## Compilar desde el código fuente

Se necesita la cadena de herramientas de Rust (MSVC en Windows, Xcode Command Line Tools en macOS y gcc en Linux), Node.js 20+ y pnpm:

```bash
pnpm install
pnpm tauri dev      # 开发模式
pnpm tauri build    # 构建本机安装包
```

Si solo quieres ver la interfaz, puedes arrancar con datos mock (proyecto de demostración fijo, sin leer ni escribir la configuración local):

```bash
pnpm dev:mock
```

Resumen de la estructura de directorios:

```text
src/                 Vue 3 前端（组件、状态、i18n）
src-tauri/src/       Rust 后端（进程、服务、版本、扫描、诊断）
src-tauri/capabilities/  Tauri 权限声明
scripts/             发版、latest.json、mock 启动脚本
```

## Proceso de publicación

1. Cambia la versión: `node scripts/set-version.mjs vX.Y.Z` (sincroniza `package.json`, `tauri.conf.json` y `Cargo.toml`).
2. Haz commit y crea la etiqueta: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. GitHub Actions compila en matriz de tres plataformas: Windows (NSIS + MSI), macOS (DMG Universal) y Linux (deb + AppImage).
4. El flujo de trabajo crea la Release, sube los artefactos y genera el manifiesto `latest.json` (la comprobación de actualizaciones dentro de la aplicación lo lee primero y no consume cuota de la API de GitHub).

## Preguntas frecuentes

**P: ¿Por qué solo se admite frp 0.52+?**
Desde 0.52 frp cambió la configuración de YAML a TOML y cambiaron tanto los campos como la estructura; las versiones anteriores no pueden usar la generación de configuración de este programa.

**P: ¿Hace falta ser administrador para instalar el servicio en Windows?**
Sí. Tanto instalar el servicio de Windows como modificar las directivas de grupo RDP requieren permisos de administrador, y el programa pedirá reiniciar con permisos elevados cuando sea necesario; el LaunchAgent de macOS y la unidad de usuario systemd de Linux son servicios de usuario y no lo necesitan.

**P: ¿Por qué el túnel muestra «Local detenido»?**
Significa que frpc ya está conectado al servidor, pero no hay ningún servicio escuchando en `localIP:localPort` del equipo. Inicia el servicio local (por ejemplo Vite o RDP) y en el siguiente sondeo el estado pasará a verde automáticamente.

**P: ¿Por qué no hay cifras de tráfico?**
frpc no ofrece estadísticas de tráfico, solo el estado de los proxies. El resumen muestra por defecto la latencia TCP real de ida y vuelta; solo después de indicar la dirección y la cuenta del panel en «Configuración → Panel de frps» se leen de frps el tráfico del día y la velocidad en tiempo real.

**P: ¿La comprobación de actualizaciones provocará limitaciones de GitHub con frecuencia?**
No. Por defecto se lee primero el `latest.json` de la release, sin consumir cuota de la API de GitHub; solo si ese archivo no existe se recurre a la API REST.

**P: ¿Por qué un proyecto importado muestra «Importado externamente» y también «Proceso externo»?**
«Importado externamente» indica que la configuración proviene de un archivo externo y que al eliminarlo solo se quita de la lista; si ese túnel lo está ejecutando otro proceso frpc del equipo, se muestra además «Proceso externo», y en ese caso este programa no puede iniciarlo ni detenerlo: hay que detenerlo en el servicio o la terminal correspondiente. Pulsa «Usar la versión de frp del sistema» para adoptar el proyecto y que lo gestione este programa.

## Licencia

[AGPL-3.0](LICENSE)

El cliente frp lo proporciona [fatedier/frp](https://github.com/fatedier/frp); este programa solo se encarga de su gestión y orquestación.
