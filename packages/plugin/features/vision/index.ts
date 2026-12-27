import { defineFeature, defineMethod } from '../../core/api.ts';

/** Thin first version, just enough for the end-to-end test. Session 2 replaces this folder. */
export default defineFeature({
	id: 'vision',
	methods: {
		'vision.look': defineMethod<{ yaw: number; pitch: number; size: number }, unknown>({
			mode: 'read',
			project: true,
			run({ yaw, pitch, size }, ctx) {
				const box = Canvas.getModelBoundingBox();
				const center = new THREE.Vector3(0, 8, 0);
				let radius = 16;
				if (!box.isEmpty()) {
					box.getCenter(center);
					radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 2);
				}
				const [a, b] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
				const camera = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 0.1, radius * 8);
				// Yaw 0 looks at the front, which faces north (-Z).
				camera.position.set(center.x - Math.sin(a) * Math.cos(b) * radius * 4, center.y + Math.sin(b) * radius * 4, center.z - Math.cos(a) * Math.cos(b) * radius * 4);
				camera.lookAt(center);
				const { renderer } = Screencam.NoAAPreview;
				renderer.setPixelRatio(1);
				renderer.setSize(size, size, false);
				renderer.setClearColor(0x000000, 0);
				let picture = '';
				Canvas.withoutGizmos(() => {
					renderer.render(Canvas.scene, camera);
					picture = renderer.domElement.toDataURL('image/png');
				});
				if (!picture) throw new Error('The picture could not be rendered');
				const data = Uint8Array.from(atob(picture.slice(picture.indexOf(',') + 1)), (c) => c.charCodeAt(0));
				ctx.attach({ mime: 'image/png', data, width: size, height: size, label: `yaw ${yaw}, pitch ${pitch}` });
				return {};
			},
		}),
	},
});
