# @podman-desktop/vite-plugin-extension-packager

Vite plugin used by the built-in extensions (`extensions/*`) to produce the folder that is shipped inside the Podman Desktop application.

After each build (including `vite build --watch`), it copies into `<extension>/builtin/<package name>/`:

- `package.json`
- `README.md` and `LICENSE`, when present
- every entry listed in the `files` field of `package.json` (same semantics as `npm pack`)

The build output directory (`build.outDir`, usually `dist`) must be listed in `files`.

```ts
import { extensionPackager } from '@podman-desktop/vite-plugin-extension-packager';

export default defineConfig({
  plugins: [extensionPackager()],
});
```
