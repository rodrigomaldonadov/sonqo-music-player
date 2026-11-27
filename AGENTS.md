# Reglas de diseño — yt-music-player

## Contexto del proyecto
- App de escritorio **Tauri v2** con UI propia: Vite + TypeScript + **Tailwind CSS v4** + Preline + `@tailwindcss/forms`. Iconos: **solo Lucide** (`lucide`).
- Ventana principal `main`: 1180×760, mín. 860×600, **sin decoraciones del sistema** (`decorations: false`): la ventana, el arrastre y los controles son responsabilidad nuestra. Hay una ventana `login` separada que carga `https://music.youtube.com`: **no rediseñes ni inyectes CSS en esa web de terceros**.
- Renderiza en **WebView2 (Windows)**. Prueba en la app real (`npm run tauri dev`, puerto 1421), no solo en navegador genérico.
- Tema oscuro deliberado (`color-scheme: dark`), paleta de acento **dinámica** derivada de la carátula (`colorthief`, variables `--c1/--c2/--c3`/`--accent`).

## Sistema de diseño existente (reutilízalo, no lo dupliques)
- Tokens en `:root` de `src/style.css`: `--bg`, `--bg-elevated`, `--glass`, `--glass-strong`, `--border`, `--border-strong`, `--text`, `--muted`, `--faint`, `--accent`, `--accent-soft`, `--accent-deep`, `--accent-surface`, `--accent-bright`, `--danger`, `--text-on-accent`, `--radius-sm/md/lg`, `--s1`…`--s8` (4/8/12/16/24/32/48/64 px).
- Base: `Inter, "Segoe UI", system-ui`, 15 px, line-height 1.5.
- Si falta un token, añádelo a `:root`; no hardcodees valores «casi iguales» en componentes ni abuses de arbitrary values de Tailwind (`p-[13px]`). Prefiere `var(--s3)`, `rounded-[var(--radius-md)]` o clases de tema.
- **Excepción documentada**: el único `!important` permitido es `body.app-hidden ... { animation-play-state: paused }`. No añadas otros.

## Reglas
1. Usa siempre la skill `ui-ux-design` antes de diseñar o revisar interfaz.
2. Inspecciona primero vistas y componentes existentes (`main.ts`, `style.css`, `player.ts`, `covers.ts`, `waveform.ts`) y define la tarea principal del usuario. No empieces por colores ni sombras.
3. Jerarquía: una acción primaria por sección; botones secundarios sin competir; etiquetas concretas («Guardar cambios», no «Aceptar»). La vista de reproducción y los controles principales deben seguir siendo los elementos más evidentes.
4. Paleta dinámica: comprueba contraste de `--text-on-accent` sobre `--accent` con carátulas claras y oscuras. El color nunca es el único modo de comunicar estado (éxito/error/favorito) y respeta `--danger` para acciones destructivas.
5. Accesibilidad objetivo **WCAG 2.2 AA**: HTML semántico, orden de encabezados, `aria-label` en controles icono, foco visible (ya existe `:focus-visible` y patrones `:focus-within`: no los elimines), navegación completa por teclado, sin trampas de foco, `prefers-reduced-motion`.
6. Ventana sin decoraciones: la barra de título personalizada, el botón de cerrar/minimizar/fijar y el arrastre deben ser accesibles por teclado y tener nombres accesibles. No bloquees los atajos globales existentes.
7. Todo control considera: default / hover / focus / active / selected / disabled / loading / empty / error / success. Los controles que aparecen solo en hover (`cover-add`, flechas del carrusel, `now-playing__actions`) deben seguir siendo alcanzables con teclado (ya usan `:focus-visible`/`:focus-within`).
8. Objetivos interactivos ≥ 44×44 px cuando sea posible; sin scroll horizontal de página; texto sin pegarse a los bordes; estados vacíos y de error con acción clara, no solo «Sin datos».
9. Movimiento: animaciones cortas y sutiles (120–250 ms), con `@media (prefers-reduced-motion: reduce)` ya implementado. Respétalo en cualquier animación nueva (incluidas transiciones de custom properties y el wave de acento).
10. Idioma de la interfaz: español, *sentence case*, terminología del usuario (nada de IDs internos ni jerga de API).

## Verificación antes de dar por terminado
- `npm run build` (tsc + vite) y `npm run tauri dev` para probar en WebView2 real.
- Captura con Windows-MCP: vista principal, búsqueda, biblioteca, now playing/letras, menú contextual, ventana de login y mini reproductor.
- Navegación solo con teclado, zoom al 200 %, textos largos, carátulas con distintos colores, estados vacío/error/sin conexión y `prefers-reduced-motion`.
- Entrega hallazgos como `[Prioridad] Hallazgo → Ubicación → Impacto → Recomendación → Criterios de aceptación`.
