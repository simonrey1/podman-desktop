# @podman-desktop/vite-plugin-extension-packager

Vite plugin used by the built-in extensions (`extensions/*`) to make their build output folder (`build.outDir`, usually `dist`) a self-contained extension folder. Podman Desktop loads `<extension>/dist` in development and in production.

During the build (including `vite build --watch`), it emits in the output folder:

- `package.json`, with `main` rewritten relative to the output folder, without `scripts`, `devDependencies` and `$schema`
- `README.md` and `LICENSE`, when present

Static assets (icons, logos, fonts referenced by `package.json` or the code) go in the `public/` folder of the extension: Vite copies it as-is in the output folder.

```ts
import { extensionPackager } from '@podman-desktop/vite-plugin-extension-packager';

export default defineConfig({
  plugins: [extensionPackager()],
});
```
