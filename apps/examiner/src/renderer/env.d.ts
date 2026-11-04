/// <reference types="vite/client" />

// Vite resolves `import './app.css'` to a side effect, but tsc has no idea
// what a .css module is and fails the build on it (TS2882). This reference
// pulls in Vite's ambient declarations for CSS, images and import.meta.env.
//
// It is scoped to the renderer on purpose: the main process has no bundler
// and must never import an asset.
