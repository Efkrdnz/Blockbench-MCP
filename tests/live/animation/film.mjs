/**
 * Pictures of a clip for the people who check it: one frame per given tick, side by side, above a floor line.
 * Only for these tests; the AI's own film strips are made by the vision feature.
 */
export function film(bb, clip, { ticks, yaw = 90, pitch = 0, size = 200, columns = 8, zoom = 1 } = {}) {
	return bb.eval(
		(clip, ticks, yaw, pitch, size, columns, zoom) => {
			const animation = window.Animation.all.find((a) => a.name === clip);
			ticks ??= Array.from({ length: Math.floor(animation.length * 20) + 1 }, (_, i) => i);
			const box = Canvas.getModelBoundingBox();
			const center = box.getCenter(new THREE.Vector3());
			const radius = ((box.getSize(new THREE.Vector3()).length() / 2) * 1.15) / zoom;
			const [a, b] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
			const camera = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 0.1, radius * 8);
			camera.position.set(center.x - Math.sin(a) * Math.cos(b) * radius * 4, center.y + Math.sin(b) * radius * 4, center.z - Math.cos(a) * Math.cos(b) * radius * 4);
			camera.lookAt(center);
			const { renderer } = Screencam.NoAAPreview;
			renderer.setPixelRatio(1);
			renderer.setSize(size, size, false);
			renderer.setClearColor(0x000000, 0);
			const sheet = document.createElement('canvas');
			sheet.width = size * Math.min(columns, ticks.length);
			sheet.height = size * Math.ceil(ticks.length / columns);
			const ctx = sheet.getContext('2d');
			ctx.fillStyle = '#c9d3da';
			ctx.fillRect(0, 0, sheet.width, sheet.height);
			const time = Timeline.time;
			const floor = size / 2 + ((center.y - box.min.y) / radius) * (size / 2);
			ticks.forEach((tick, i) => {
				const [x, y] = [(i % columns) * size, Math.floor(i / columns) * size];
				Timeline.time = tick / 20;
				Animator.showDefaultPose(true);
				Animator.stackAnimations([animation], false, 0, { effects: false });
				Canvas.withoutGizmos(() => {
					renderer.render(Canvas.scene, camera);
					ctx.fillStyle = '#8d9a77';
					if (!pitch) ctx.fillRect(x, y + floor, size, 2);
					ctx.drawImage(renderer.domElement, x, y);
				});
				ctx.fillStyle = '#222';
				ctx.font = '13px sans-serif';
				ctx.fillText(`t${tick}`, x + 6, y + 16);
				ctx.strokeStyle = '#ffffff80';
				ctx.strokeRect(x + 0.5, y + 0.5, size, size);
			});
			Timeline.time = time;
			Animator.showDefaultPose();
			if (Modes.animate) Animator.preview();
			return sheet.toDataURL('image/png').split(',')[1];
		},
		clip, ticks, yaw, pitch, size, columns, zoom,
	);
}
