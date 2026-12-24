import { describe, expect, it } from 'vitest';
import { data, request } from './support/api';
import { createAdmin, registerAndLogin } from './support/users';
import { createTestPdf, lessonForm } from './support/pdf';

interface Course {
	uuid: string;
	order: number;
	color: string;
	script: boolean;
	lesson: boolean;
}

describe('Course library', () => {
	it('allows an admin to create and edit a lesson and a user to read its PDF', async () => {
		const admin = await createAdmin();
		const user = await registerAndLogin('ci-library-user@example.test');
		const pdf = createTestPdf();

		await request('/admin/export-emails', { token: admin });
		const course = await data<Course>('/admin/courses', {
			method: 'POST',
			token: admin,
			status: 201,
			form: lessonForm('#123456', 'script', pdf),
		});
		expect(course.uuid).toBeTruthy();
		expect(course).toMatchObject({ order: 0, script: true });

		await request('/admin/courses/' + course.uuid, {
			method: 'PATCH',
			token: admin,
			form: lessonForm('#654321', 'lesson', pdf),
		});

		const courses = await data<Course[]>('/courses');
		expect(courses).toHaveLength(1);
		expect(courses[0]).toMatchObject({
			uuid: course.uuid,
			color: '#654321',
			script: true,
			lesson: true,
		});

		for (const suffix of ['', '/download']) {
			const response = await request('/courses/1/files/lesson' + suffix, {
				token: user,
			});
			expect(response.headers.get('content-type')).toMatch(/application\/pdf/i);
			expect(Buffer.from(await response.arrayBuffer())).toEqual(pdf);
		}
	});
});
