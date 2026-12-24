import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createOnDemandRenderController } from './onDemandRender';
import {
  classifyModelLoadError,
  disposeHelperObject,
  disposeObject3DDeterministic,
} from './threeSharedPool';

test('on-demand render controller wakes on dirty/damping/anim and goes 0-FPS idle', () => {
  const ctrl = createOnDemandRenderController(true);

  // Initial dirty render (2 frames)
  assert.equal(
    ctrl.shouldRenderFrame({
      hasActiveAnimation: false,
      autoRotate: false,
      recording: false,
      documentHidden: false,
    }),
    true
  );
  ctrl.consumeFrame();
  ctrl.consumeFrame();

  // After damping frames drain, must be completely idle
  assert.equal(
    ctrl.shouldRenderFrame({
      hasActiveAnimation: false,
      autoRotate: false,
      recording: false,
      documentHidden: false,
    }),
    false
  );

  // Camera drag wakes for 3 frames then returns to idle
  ctrl.markDirty(3);
  for (let i = 0; i < 3; i += 1) {
    assert.equal(
      ctrl.shouldRenderFrame({
        hasActiveAnimation: false,
        autoRotate: false,
        recording: false,
        documentHidden: false,
      }),
      true
    );
    ctrl.consumeFrame();
  }
  assert.equal(
    ctrl.shouldRenderFrame({
      hasActiveAnimation: false,
      autoRotate: false,
      recording: false,
      documentHidden: false,
    }),
    false
  );

  // Hidden tab pauses rendering even when animation/autoRotate is active (unless recording)
  assert.equal(
    ctrl.shouldRenderFrame({
      hasActiveAnimation: true,
      autoRotate: true,
      recording: false,
      documentHidden: true,
    }),
    false
  );
  assert.equal(
    ctrl.shouldRenderFrame({
      hasActiveAnimation: false,
      autoRotate: false,
      recording: true,
      documentHidden: true,
    }),
    true
  );
});

test('deterministic disposal across 20 repeated model swaps leaves zero unreleased resources', () => {
  let liveGeometries = 0;
  let liveMaterials = 0;
  let liveTextures = 0;

  for (let swap = 0; swap < 20; swap += 1) {
    const root = new THREE.Group();
    const sharedTex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    liveTextures += 1;
    const origTexDispose = sharedTex.dispose.bind(sharedTex);
    sharedTex.dispose = () => {
      liveTextures -= 1;
      origTexDispose();
    };

    const sharedMat = new THREE.MeshStandardMaterial({ map: sharedTex });
    liveMaterials += 1;
    const origMatDispose = sharedMat.dispose.bind(sharedMat);
    sharedMat.dispose = () => {
      liveMaterials -= 1;
      origMatDispose();
    };

    // Two meshes sharing the same material + texture (tests no double-dispose)
    for (let m = 0; m < 2; m += 1) {
      const geo = new THREE.BoxGeometry(1, 1, 1);
      liveGeometries += 1;
      const origGeoDispose = geo.dispose.bind(geo);
      geo.dispose = () => {
        liveGeometries -= 1;
        origGeoDispose();
      };
      root.add(new THREE.Mesh(geo, sharedMat));
    }

    const grid = new THREE.GridHelper(4, 4);
    const axes = new THREE.AxesHelper(1);

    const summary = disposeObject3DDeterministic(root);
    disposeHelperObject(grid);
    disposeHelperObject(axes);

    assert.equal(summary.geometriesDisposed, 2);
    assert.equal(summary.materialsDisposed, 1);
    assert.equal(summary.texturesDisposed, 1);
    assert.equal(liveGeometries, 0, `Geometry leak on swap ${swap + 1}`);
    assert.equal(liveMaterials, 0, `Material leak on swap ${swap + 1}`);
    assert.equal(liveTextures, 0, `Texture leak on swap ${swap + 1}`);
  }
});

test('classifyModelLoadError provides actionable hints for Draco, KTX2, 404, and corrupt GLB', () => {
  const draco = classifyModelLoadError(new Error('DRACOLoader: failed to load wasm'), 'hero.glb');
  assert.match(draco.summary, /Draco/i);
  assert.match(draco.hint, /draco/i);

  const ktx2 = classifyModelLoadError(new Error('KTX2Loader basis transcoder error'), 'hull.glb');
  assert.match(ktx2.summary, /KTX2/i);

  const missing = classifyModelLoadError(new Error('404 Not Found'), 'scene.gltf');
  assert.match(missing.summary, /not found/i);
  assert.match(missing.hint, /\.bin/i);

  const corrupt = classifyModelLoadError(new Error('Unexpected token in JSON'), 'broken.glb');
  assert.match(corrupt.summary, /Corrupt/i);
});
