# Three.js r137 ocean dependencies

`Water.js` and `Sky.js` are copied from the Three.js 0.137.0 `examples/js/objects/` directory. They match the Three.js version loaded by `static/index.html`. See `LICENSE` for the upstream MIT license.

Local change: `Water.dispose()` releases its private reflection render target. The scenario viewer also disposes its own normal texture, geometry and material.

`../../textures/waternormals.jpg` comes from the same upstream r137 tag, `examples/textures/waternormals.jpg`.

`three.min.js` (build/) and `OrbitControls.js`, `CopyShader.js`, `LuminosityHighPassShader.js`, `EffectComposer.js`, `RenderPass.js`, `UnrealBloomPass.js`, `ShaderPass.js`, `GLTFLoader.js`, `DecalGeometry.js` (examples/js/) are unmodified copies from the same 0.137.0 package on jsdelivr. They used to load from the CDN one by one; intermittent CDN load failures left the roll viewer without post-processing or controls, so they are served locally now (same version, no behaviour change).
