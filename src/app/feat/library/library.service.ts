import { AccessService } from '@feat/access/access.service';
import { BadRequestException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Course } from './types';

import { UsersService } from '@feat/users/users.service';

import { createReadStream, existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';

import { Response } from 'express';
import { join } from 'path';
import { ZipService } from './zip.service';

@Injectable()
export class LibraryService {
	constructor(
		@InjectRepository(Course) private courseRepository: Repository<Course>,
		private readonly usersService: UsersService,
		private readonly zipService: ZipService,
		private readonly access: AccessService
	) {}

	getAllCourses = async () =>
		(await this.courseRepository.find({ loadEagerRelations: true })).sort(
			(a, b) => a.order - b.order
		);

	updateProgression = async (uuid: string, currentLessonIndex: number) => {
		const index = Number(currentLessonIndex);
		await this.access.assertLessonAccess(uuid, index);
		await this.usersService.update(uuid, { currentLessonIndex: index });
		return { currentLessonIndex: index };
	};

	private async authorizedFolder(uuid: string, index: number) {
		const number = Number(index);
		if (!Number.isSafeInteger(number) || number < 1) {
			throw new BadRequestException('Index de leçon invalide');
		}
		await this.access.assertLessonAccess(uuid, number - 1);
		const course = await this.courseRepository.findOneBy({ order: number - 1 });
		if (!course) throw new NotFoundException('Leçon introuvable');
		return course.uuid;
	}

	private validateFileName(fileName: string) {
		if (!fileName || !/^[\p{L}\p{N}-]+$/u.test(fileName)) {
			throw new BadRequestException('Nom de fichier invalide');
		}
	}

	async getStreamableFile(uuid: string, p: { index: number; fileName: string }) {
		const folder = await this.authorizedFolder(uuid, p.index);
		this.validateFileName(p.fileName);
		const filePath = `uploads/courses/${folder}/${p.fileName}.pdf`;
		if (!existsSync(filePath)) {
			throw new NotFoundException('Fichier introuvable');
		}
		return new StreamableFile(createReadStream(join(process.cwd(), filePath)));
	}

	async downloadPdf(
		uuid: string,
		p: { index: number; fileName: string },
		res: Response<any, Record<string, any>>
	) {
		const folder = await this.authorizedFolder(uuid, p.index);
		this.validateFileName(p.fileName);
		const filePath = `uploads/courses/${folder}/${p.fileName}.pdf`;

		// Check if the file exists
		if (!existsSync(filePath)) {
			throw new NotFoundException('Fichier introuvable');
		}

		// Set response headers for PDF download
		res.setHeader('Content-Type', 'application/pdf');
		res.attachment(`${p.fileName}.pdf`);

		// Create a read stream from the file path
		const fileStream = createReadStream(filePath);

		// Pipe the file stream to the response
		fileStream.pipe(res);
	}

	async downloadCourse(uuid: string, index: number, res: Response<any, Record<string, any>>) {
		const folder = await this.authorizedFolder(uuid, index);
		const lessonPath = `uploads/courses/${folder}`;
		const temp = mkdtempSync(join(tmpdir(), 'lmc-zip-'));
		const outputZip = join(temp, `${index}.zip`);
		const cleanup = () => rmSync(temp, { recursive: true, force: true });

		try {
			await this.zipService.zipDirectory(lessonPath, outputZip);
		} catch (error) {
			cleanup();
			res
				.status(500)
				.send(
					'Could not create zip file: ' +
						(error instanceof Error ? error.message : 'unknown error')
				);
			return;
		}

		res.download(outputZip, err => {
			if (err && !res.headersSent) {
				res.status(500).send('Could not download the file');
			}
			cleanup();
		});
	}
}
