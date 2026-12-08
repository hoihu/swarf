/**
 * A first run's stop on the camera overlay: the marker sits on the stop's spot, and through the
 * overlay's matrices (scene → work → machine with the work offset → camera, as Viewer's
 * placeCamView builds them) lands on the pixel the lens model gives for that spot.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { glProjection, glView, project, rodrigues, type Lens, type Pose, type V3 } from '../src/lib/camera/geometry.ts';
import { sceneToWork, stopMarker } from '../src/lib/scene.ts';

const lens: Lens = { width: 1280, height: 720, fx: 1100, fy: 1095, cx: 652, cy: 347, dist: [0, 0, 0, 0, 0] };
// looking down on the table from 400 mm above machine (-160, -95)
const pose: Pose = { R: rodrigues([Math.PI, 0, 0]), t: [160, -95, 400] };
const wco: V3 = [-200, -120, -80];

function overlayCamera(lathe: boolean): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera();
  cam.projectionMatrix.fromArray(glProjection(lens, 5, 5000));
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  cam.matrixAutoUpdate = false;
  cam.matrix.copy(new THREE.Matrix4().fromArray(glView(pose)).multiply(new THREE.Matrix4().makeTranslation(...wco)).multiply(sceneToWork(lathe))).invert();
  cam.updateMatrixWorld(true);
  return cam;
}

describe('the first-run stop marker on the camera overlay', () => {
  for (const lathe of [false, true]) {
    it(`${lathe ? 'lathe' : 'mill'}: its centre is the stop's spot, and lands on the lens model's pixel for it plus the work offset`, () => {
      const at = lathe ? { x: 13.5, y: 0, z: 2 } : { x: 23.2, y: 18.2, z: 1 };
      const m = stopMarker(at, lathe);
      const work = m.position.clone().applyMatrix4(sceneToWork(lathe));
      expect([work.x, work.y, work.z]).toEqual([at.x, at.y, at.z].map((v) => expect.closeTo(v, 9)));
      const [u, v] = project(lens, pose, [at.x + wco[0], at.y + wco[1], at.z + wco[2]])!;
      const ndc = m.position.clone().project(overlayCamera(lathe));
      expect(((ndc.x + 1) / 2) * lens.width - 0.5).toBeCloseTo(u, 6);
      expect(((1 - ndc.y) / 2) * lens.height - 0.5).toBeCloseTo(v, 6);
      expect(Math.abs(ndc.z)).toBeLessThan(1);
    });
  }

  it('a spot behind the camera: no pixel, and outside what the overlay draws', () => {
    const at = { x: 40, y: 25, z: 600 };
    expect(project(lens, pose, [at.x + wco[0], at.y + wco[1], at.z + wco[2]])).toBeNull();
    const ndc = stopMarker(at, false).position.clone().project(overlayCamera(false));
    expect(Math.abs(ndc.z)).toBeGreaterThan(1);
  });
});
