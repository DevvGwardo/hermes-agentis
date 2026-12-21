import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_WEIGHT_SUM_ERROR_THRESHOLD,
  buildVisualQaPrompt,
  inspectColor0Attribute,
  inspectSkinWeightsArray,
  inspectTrackLoopClosure,
  isColliderMeshName,
  scanRgbaForMagentaPixels,
  type GlbQaReport,
} from './glbQaInspector';

test('isColliderMeshName matches COL_* and *collider* case-insensitively', () => {
  assert.equal(isColliderMeshName('COL_Chest_Physics'), true);
  assert.equal(isColliderMeshName('col_hull_deck'), true);
  assert.equal(isColliderMeshName('DeckCollider_01'), true);
  assert.equal(isColliderMeshName('BodyMesh'), false);
  assert.equal(isColliderMeshName('Column_Stone'), false);
  assert.equal(isColliderMeshName(''), false);
});

test('inspectColor0Attribute flags dummy Uint16 COLOR_0 on textured meshes as fail', () => {
  const fail = inspectColor0Attribute({
    arrayType: 'Uint16Array',
    isUint16: true,
    hasBaseColorTexture: true,
    meshName: 'Captain_Body',
    meshUuid: 'u1',
  });
  assert.ok(fail);
  assert.equal(fail.severity, 'fail');
  assert.equal(fail.isUint16, true);

  const warn = inspectColor0Attribute({
    arrayType: 'Float32Array',
    isUint16: false,
    hasBaseColorTexture: true,
    meshName: 'Parrot_Wing',
    meshUuid: 'u2',
  });
  assert.ok(warn);
  assert.equal(warn.severity, 'warn');
});

test('inspectSkinWeightsArray reports unweighted verts, >4 influences, and weight-sum error', () => {
  // 3 vertices with 4 slots each: v0 normalized, v1 unweighted, v2 drifted sum
  const weights = new Float32Array([
    0.5, 0.5, 0, 0,
    0, 0, 0, 0,
    0.4, 0.4, 0.1, 0.05,
  ]);
  const res = inspectSkinWeightsArray(weights, 4);
  assert.equal(res.vertexCount, 3);
  assert.equal(res.unweightedVerts, 1);
  assert.equal(res.over4Influences, 0);
  assert.ok(res.maxWeightSumError > MAX_WEIGHT_SUM_ERROR_THRESHOLD);

  // 1 vertex with 5 non-zero influences
  const over4 = new Float32Array([0.2, 0.2, 0.2, 0.2, 0.2]);
  const res5 = inspectSkinWeightsArray(over4, 5);
  assert.equal(res5.over4Influences, 1);
  assert.equal(res5.unweightedVerts, 0);
  assert.ok(res5.maxWeightSumError <= MAX_WEIGHT_SUM_ERROR_THRESHOLD);
});

test('inspectTrackLoopClosure checks position delta and antipodal quaternion equivalence', () => {
  const closed = inspectTrackLoopClosure('Idle', 2.0, [
    { name: 'root.position', type: 'vector', valueSize: 3, values: [0, 1, 0, 0, 1.2, 0, 0, 1, 0] },
    // q and -q represent the same orientation -> 0 rad error
    { name: 'head.quaternion', type: 'quaternion', valueSize: 4, values: [0, 0, 0, 1, 0, 0, 0, -1] },
  ]);
  assert.equal(closed.closed, true);
  assert.equal(closed.maxPositionError, 0);
  assert.equal(closed.maxRotationErrorRad, 0);

  const open = inspectTrackLoopClosure('Walk', 1.0, [
    { name: 'root.position', type: 'vector', valueSize: 3, values: [0, 0, 0, 0.25, 0, 0] },
  ]);
  assert.equal(open.closed, false);
  assert.equal(open.maxPositionError, 0.25);
});

test('scanRgbaForMagentaPixels detects missing-texture magenta and ignores normal pixels', () => {
  const clean = new Uint8Array([
    120, 140, 160, 255,
    100, 100, 100, 255,
    200, 180, 150, 255,
    255, 0, 255, 0, // transparent magenta ignored
  ]);
  assert.equal(scanRgbaForMagentaPixels(clean, 4, 'bark').flagged, false);

  const pink = new Uint8Array([
    255, 0, 255, 255,
    250, 10, 240, 255,
    245, 5, 255, 255,
    255, 0, 255, 255,
  ]);
  const res = scanRgbaForMagentaPixels(pink, 4, 'Image_0.021');
  assert.equal(res.flagged, true);
  assert.equal(res.magentaPixels, 4);
  assert.equal(res.ratio, 1);
});

test('buildVisualQaPrompt formats findings and clean passes clearly', () => {
  const cleanReport: GlbQaReport = {
    color0Warnings: [],
    skinning: { skinnedMeshCount: 1, unweightedVerts: 0, over4Influences: 0, maxWeightSumError: 0, status: 'pass' },
    missingUvs: [],
    magentaTextures: [],
    colliderMeshNames: ['COL_Body'],
    colliderMeshUuids: ['c1'],
    aoUv2CopiedCount: 1,
    loopClosure: [],
    unclosedClips: 0,
    issueCount: 0,
  };
  const okPrompt = buildVisualQaPrompt('parrot.glb', '/assets/parrot.glb', cleanReport, '8.2k tris');
  assert.ok(okPrompt.includes('All checks passed'));
  assert.ok(okPrompt.includes('1 COL_* collider(s)'));
});
