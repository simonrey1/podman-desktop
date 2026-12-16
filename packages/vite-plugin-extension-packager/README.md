# @podman-desktop/vite-plugin-extension-packager

Vite plugin making the build output folder (`build.outDir`, usually `dist`) of a [Podman Desktop](https://podman-desktop.io) extension a self-contained extension folder.

During the build (including `vite build --watch`), it emits in the output folder:

- `package.json`, with `main` rewritten relative to the output folder, without `scripts`, `devDependencies` and `$schema`
- `README.md` and `LICENSE`, when present
- the files and folders listed in the `assets` option: a path relative to the vite root keeps its relative path, `{ src, dest }` copies `src` (which may be outside the vite root, e.g. a `LICENSE` at the root of a multi-package repository) to `dest`

Files in the `public/` folder are also copied as-is by Vite. Supports Vite 6, 7 and 8.

## Usage

```ts
// vite.config.ts
import { extensionPackager } from '@podman-desktop/vite-plugin-extension-packager';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [extensionPackager({ assets: ['icon.png', 'media'] })],
  build: {
    outDir: 'dist',
    lib: { entry: 'src/extension.ts', formats: ['cjs'], fileName: () => 'extension.js' },
  },
});
```

With `"main": "./dist/extension.js"` in `package.json`, `dist/` contains everything Podman Desktop needs, so the `Containerfile` of the extension image only needs:

```dockerfile
COPY dist/ /extension/
```
