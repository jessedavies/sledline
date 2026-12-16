import { defineConfig } from 'vite';

// Relative asset paths, so the build works under github.io/sledline/ as well as at a root.
export default defineConfig({ base: './' });
