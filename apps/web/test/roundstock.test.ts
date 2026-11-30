/**
 * Round stock in the rotary in the app: the stock form offers it only on a mill with a rotary,
 * and the preview draws the bar as a cylinder along X with the rotary's chuck, not a block.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EXAMPLES, RotaryMaterial, generate, millWithRotary, openJobFile, rotaryOf, simulate } from '@swarf/cam';
import { stockKinds, switchStock } from '../src/lib/form.ts';
import { rotaryChuck, roundMesh } from '../src/lib/scene.ts';

const pin = () => openJobFile(readFileSync(new URL('../../../packages/cam/test/parts/mill/cross-drilled-pin.json', import.meta.url), 'utf8'));

describe('the stock form', () => {
  it('offers round stock only on a mill with a rotary', () => {
    const mill = EXAMPLES.mill();
    expect(stockKinds(mill)).toEqual([]);
    expect(stockKinds(EXAMPLES.lathe())).toEqual([]);
    expect(stockKinds({ ...mill, machine: millWithRotary(60, 40) })).toEqual(['block', 'round']);
    // round stock left after the rotary was switched off: the way back to a block stays
    expect(stockKinds({ ...pin(), machine: EXAMPLES.mill().machine })).toEqual(['block', 'round']);
  });

  it('switching kinds keeps the size', () => {
    const round = switchStock({ kind: 'block', x: 80, y: 30, z: 20, top: 0 }, 'round');
    expect(round).toEqual({ kind: 'round', diameter: 20, length: 80 });
    expect(switchStock(round, 'block')).toEqual({ kind: 'block', x: 80, y: 20, z: 20, top: 0 });
    expect(switchStock(round, 'round')).toBe(round);
  });
});

/** Every vertex of the group's meshes, in scene coordinates. */
function vertices(g: THREE.Object3D): THREE.Vector3[] {
  g.updateMatrixWorld(true);
  const out: THREE.Vector3[] = [];
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const p = m.geometry.getAttribute('position');
    for (let k = 0; k < p.count; k++) out.push(new THREE.Vector3().fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld));
  });
  return out;
}

/** Where a ray straight down at (x, work y) first meets the group, scene height (null: nothing). */
function topAt(g: THREE.Object3D, x: number, y: number): number | null {
  g.updateMatrixWorld(true);
  const hit = new THREE.Raycaster(new THREE.Vector3(x, 100, -y), new THREE.Vector3(0, -1, 0)).intersectObject(g, true)[0];
  return hit ? hit.point.y : null;
}

describe('the round bar in the preview', () => {
  const job = pin();
  const m = simulate(job, generate(job).program, Infinity, { walls: true }).material;
  if (!(m instanceof RotaryMaterial)) throw new Error('no rotary material');
  const bar = roundMesh(m);

  it('is a cylinder along X: X0 to its length, its radius round the axis, no block', () => {
    const v = vertices(bar);
    expect(v.length).toBeGreaterThan(1000);
    const r = 6;
    for (const p of v) {
      expect(p.x).toBeGreaterThanOrEqual(-1e-6);
      expect(p.x).toBeLessThanOrEqual(40 + 1e-6);
      expect(Math.hypot(p.y, p.z)).toBeLessThanOrEqual(r + 0.25); // within a cell of the grid (a block corner: 8.5)
    }
    const box = new THREE.Box3().setFromPoints(v);
    expect(box.min.toArray().map((n) => Math.round(n))).toEqual([0, -r, -r]);
    expect(box.max.toArray().map((n) => Math.round(n))).toEqual([40, r, r]);
    expect(bar.children.some((c) => (c as THREE.LineSegments).isLineSegments)).toBe(false);
  });

  it('shows the hole drilled through at X25, and the bar whole beside it', () => {
    expect(topAt(bar, 10, 0)).toBeCloseTo(6, 0);
    const hole = topAt(bar, 25, 0);
    expect(hole === null || hole < -5).toBe(true);
    // and from below too
    bar.updateMatrixWorld(true);
    const up = new THREE.Raycaster(new THREE.Vector3(25, -100, 0), new THREE.Vector3(0, 1, 0)).intersectObject(bar, true)[0];
    expect(up === undefined || up.point.y > 5).toBe(true);
  });

  it("the rotary's chuck: a cylinder of its diameter behind the jaw face", () => {
    const box = new THREE.Box3().setFromPoints(vertices(rotaryChuck(rotaryOf(job)!.chuck)));
    expect(box.min.x).toBeCloseTo(-40);
    expect(box.max.x).toBeCloseTo(0);
    expect(box.max.y).toBeCloseTo(30);
    expect(box.max.z).toBeCloseTo(30);
  });
});
