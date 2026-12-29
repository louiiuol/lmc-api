import type { StreamableFile } from '@nestjs/common';
import { Header, Param, Query, Res } from '@nestjs/common';

import { Controller, Get, PartialUpdate } from '@shared/decorators';
import { CurrentUser } from '@shared/decorators/current-user.decorator';
import type { Response } from 'express';
import { LibraryService } from './library.service';
import { CourseViewDto } from './types';

@Controller({ path: 'courses', name: 'Librairie' })
export class LibraryController {
	constructor(private readonly libraryService: LibraryService) {}

	@Get({
		description: "Récupération de l'ensemble des leçons de l'année scolaire.",
		returnType: CourseViewDto,
		array: true,
	})
	async getAllCourses() {
		return await this.libraryService.getAllCourses();
	}

	@Get({
		path: ':index/files/:fileName',
		description: "Récupération d'un fichier d'une leçon, sous forme de stream.",
		restriction: 'user',
	})
	@Header('Content-type', 'application/pdf')
	@Header('Cache-Control', 'private, no-store')
	async getFile(
		@Param() p: { index: number; fileName: string },
		@CurrentUser() user
	): Promise<StreamableFile> {
		return await this.libraryService.getStreamableFile(user.uuid, p);
	}

	@Get({
		path: ':index/files/:fileName/download',
		description: "Récupération d'un fichier d'une leçon, au format pdf.",
		restriction: 'user',
	})
	async downloadPdf(
		@Param() p: { index: number; fileName: string },
		@CurrentUser() user,
		@Res() res: Response
	) {
		res.setHeader('Cache-Control', 'private, no-store');
		await this.libraryService.downloadPdf(user.uuid, p, res);
	}

	@Get({
		path: ':index/download',
		description:
			"Téléchargement de l'ensemble des fichiers d'une leçon compressé dans un fichier zip.",
		restriction: 'user',
	})
	async downloadLesson(@Param() p: { index: number }, @CurrentUser() user, @Res() res: Response) {
		res.setHeader('Cache-Control', 'private, no-store');
		await this.libraryService.downloadCourse(user.uuid, p.index, res);
	}

	@PartialUpdate({
		path: 'currentLesson',
		description:
			"Mis à jour de l'index de progression de l'utilisateur connecté.",
		restriction: 'user',
	})
	async setCurrentLesson(
		@CurrentUser() user,
		@Query('index') currentLessonIndex: number
	) {
		return await this.libraryService.updateProgression(
			user.uuid,
			currentLessonIndex
		);
	}
}
