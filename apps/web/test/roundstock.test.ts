/**
 * Round stock in the rotary in the app: the stock form offers it only on a mill with a rotary,
 * and the preview draws the bar as a cylinder along X with the rotary's chuck, not a block.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EXAMPLES, RotaryMaterial, generate, millWithRotary, openJobFile, rotaryOf, simulate, walk } from '@swarf/cam';
import { stockKinds, switchStock } from '../src/lib/form.ts';
import { anglesOf, partAngle, pathGeometry, rotaryChuck, roundMesh, toScene, turnTo } from '../src/lib/scene.ts';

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

  it("the rotary's chuck: a cylinder of its diameter behind the jaw face, no tailstock unless one is set", () => {
    const chuck = rotaryOf(job)!.chuck;
    const g = rotaryChuck(job)!;
    expect(g.children.length).toBe(1);
    const box = new THREE.Box3().setFromPoints(vertices(g));
    expect([box.min.x, box.max.x, box.max.y, box.max.z]).toEqual([chuck.x0, chuck.x1, chuck.r, chuck.r].map((n) => expect.closeTo(n)));
    expect(box.max.x).toBeCloseTo(0);
  });

  it('the tailstock, when set, against the free end at its size; with the chuck on the right, the other way round', () => {
    const len = job.stock.kind === 'round' ? job.stock.length : 0;
    const rot = job.machine.rotary!;
    const withTail = { ...job, machine: { ...job.machine, rotary: { ...rot, tailstock: { diameter: 24, length: 50 } } } };
    const [, tail] = rotaryChuck(withTail)!.children;
    const box = new THREE.Box3().setFromPoints(vertices(tail!));
    expect([box.min.x, box.max.x, box.max.y, box.max.z]).toEqual([len, len + 50, 12, 12].map((n) => expect.closeTo(n)));
    const right = { ...withTail, machine: { ...withTail.machine, rotary: { ...withTail.machine.rotary, chuckSide: 'right' as const } } };
    const [c2, t2] = rotaryChuck(right)!.children;
    expect(new THREE.Box3().setFromPoints(vertices(c2!)).min.x).toBeCloseTo(len);
    expect(new THREE.Box3().setFromPoints(vertices(t2!)).max.x).toBeCloseTo(0);
    expect(new THREE.Box3().setFromPoints(vertices(t2!)).min.x).toBeCloseTo(-50);
  });

  it('no rotary fixture for block stock or on a lathe', () => {
    expect(rotaryChuck(EXAMPLES.mill())).toBeNull();
    expect(rotaryChuck({ ...EXAMPLES.mill(), machine: millWithRotary(60, 40) })).toBeNull();
    expect(rotaryChuck(EXAMPLES.lathe())).toBeNull();
  });
});

const hex = () => openJobFile(readFileSync(new URL('../../../packages/cam/test/parts/mill/hex-flats.json', import.meta.url), 'utf8'));
const rotaryOfJob = (job: ReturnType<typeof hex>): RotaryMaterial => {
  const m = simulate(job, generate(job).program, Infinity, { walls: true }).material;
  if (!(m instanceof RotaryMaterial)) throw new Error('no rotary material');
  return m;
};
/** Scene → work: (x, y, z) → (x, −z, y). */
const work = (p: THREE.Vector3) => ({ x: p.x, y: -p.z, z: p.y });

describe('the hex in the preview', () => {
  const m = rotaryOfJob(hex());
  const skin = vertices(roundMesh(m))
    .map(work)
    .filter((p) => p.x > 5.5 && p.x < 29.9 && Math.hypot(p.y, p.z) > 7); // the flats, not the shoulder or the end face
  // the flat cut at A: its outward side is work +Z turned back into the part, (−sin A, cos A)
  const out = (p: { y: number; z: number }) => Math.max(...[0, 60, 120, 180, 240, 300].map((a) => -p.y * Math.sin((a * Math.PI) / 180) + p.z * Math.cos((a * Math.PI) / 180)));

  it('has its skin on the six flats, the corners at 8.5 / cos 30°, the underside too', () => {
    expect(skin.length).toBeGreaterThan(500);
    for (const p of skin) {
      expect(out(p)).toBeLessThanOrEqual(8.5 + m.cell);
      expect(out(p)).toBeGreaterThanOrEqual(8.5 - m.cell);
    }
    expect(skin.reduce((n, p) => Math.max(n, Math.hypot(p.y, p.z)), 0)).toBeCloseTo(8.5 / Math.cos(Math.PI / 6), 0);
    expect(skin.reduce((n, p) => Math.min(n, p.z), 0)).toBeCloseTo(-8.5, 0);
  });

  it('a single flat on top is not mirrored underneath', () => {
    const job = hex();
    delete (job.operations[0] as { around?: unknown }).around;
    const bar = roundMesh(rotaryOfJob(job));
    expect(topAt(bar, 15, 0)).toBeCloseTo(8.5, 1);
    const up = new THREE.Raycaster(new THREE.Vector3(15, -100, 0), new THREE.Vector3(0, 1, 0)).intersectObject(bar, true)[0];
    expect(up?.point.y).toBeCloseTo(-10, 1);
  });
});

describe('the part and its toolpath turn with A', () => {
  const job = hex();
  const program = generate(job).program;
  const angles = anglesOf(program);
  const path = pathGeometry(program, null);
  const pos = path.geometry.getAttribute('position');

  it('at move k the part is turned to the angle the program is at', () => {
    const steps = [...walk(program)];
    expect(angles.length).toBe(steps.length + 1);
    expect(new Set(angles)).toEqual(new Set([0, 60, 120, 180, 240, 300]));
    const group = new THREE.Group();
    for (const s of steps) {
      expect(angles[s.index]).toBe(s.a);
      turnTo(group, angles[s.index]!);
      expect(group.rotation.x).toBeCloseTo((-s.a * Math.PI) / 180);
      // the line of the move, on the part turned to where it is cut, ends where the tool does
      group.updateMatrixWorld(true);
      const end = work(new THREE.Vector3().fromBufferAttribute(pos, path.vertexEnd[s.index]! - 1).applyMatrix4(group.matrixWorld));
      expect(end.x).toBeCloseTo(s.move.to.x, 4);
      expect(end.y).toBeCloseTo(s.move.to.y, 4);
      expect(end.z).toBeCloseTo(s.move.to.z, 4);
    }
  });

  it("a connected machine's A turns the part; without one it stays at the scrubbed angle", () => {
    const g = new THREE.Group();
    turnTo(g, partAngle(job, 120, 90));
    expect(g.rotation.x).toBeCloseTo(-Math.PI / 2);
    expect(partAngle(job, 120, undefined)).toBe(120);
    expect(partAngle(job, 0, undefined)).toBe(0);
    // +A turning the top to the front: the program's angles are written negated, so the machine's are read back so
    const front = { ...job, machine: { ...job.machine, rotary: { ...job.machine.rotary!, positive: 'top-to-front' as const } } };
    expect(partAngle(front, 0, -90)).toBe(90);
    // block stock: nothing turns, whatever the controller says
    expect(partAngle(EXAMPLES.mill(), 0, 90)).toBe(0);
  });

  it('a job with no A stays at 0, its toolpath drawn as before', () => {
    const block = generate(EXAMPLES.mill()).program;
    expect(anglesOf(block).every((a) => a === 0)).toBe(true);
    const p = pathGeometry(block, null).geometry.getAttribute('position');
    const steps = [...walk(block)];
    const g = pathGeometry(block, null);
    const last = steps.at(-1)!;
    const q = toScene(last.move.to, false);
    expect([p.getX(g.vertexEnd.at(-1)! - 1), p.getY(g.vertexEnd.at(-1)! - 1), p.getZ(g.vertexEnd.at(-1)! - 1)]).toEqual([q.x, q.y, q.z].map(Math.fround));
  });
});
