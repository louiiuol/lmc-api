// A valid one-page PDF fixture, generated without real teaching material.
export function createTestPdf(): Buffer {
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
	];
	let pdf = '%PDF-1.4\n';
	const offsets: number[] = [];
	objects.forEach((value, i) => {
		offsets.push(Buffer.byteLength(pdf));
		pdf += i + 1 + ' 0 obj\n' + value + '\nendobj\n';
	});
	const start = Buffer.byteLength(pdf);
	pdf += 'xref\n0 4\n0000000000 65535 f \n';
	pdf += offsets
		.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n')
		.join('');
	pdf +=
		'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
	return Buffer.from(pdf);
}

export function lessonForm(
	color: string,
	file: 'script' | 'lesson',
	pdf: Buffer
): FormData {
	const form = new FormData();
	form.set('color', color);
	form.set(
		file,
		new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }),
		'fixture.pdf'
	);
	return form;
}
