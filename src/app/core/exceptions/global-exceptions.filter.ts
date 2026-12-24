import {
	ArgumentsHost,
	BadRequestException,
	Catch,
	ExceptionFilter,
	ForbiddenException,
	HttpException,
	Injectable,
	Logger,
	UnauthorizedException,
} from '@nestjs/common';
import { APIErrorResponse } from '@shared/types/api-response';
import { Response } from 'express';
import { IncomingMessage } from 'http';
import { EntityNotFoundError, QueryFailedError } from 'typeorm';

type CaughtExceptions =
	| QueryFailedError
	| EntityNotFoundError
	| HttpException
	| ForbiddenException
	| UnauthorizedException
	| BadRequestException;

const HttpCodes: { [key: string]: number } = {
	UnauthorizedException: 401,
	ForbiddenException: 403,
	NotFoundException: 404,
	QueryFailedError: 409,
	EntityNotFoundError: 404,
	BadRequestException: 422,
	undefined: 500,
};

/**
 * Custom exception filter to convert Exceptions thrown by the application and
 * format the response as ApiErrorResponse object.
 * @see also @https://docs.nestjs.com/exception-filters
 */
@Injectable()
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
	catch(exception: CaughtExceptions, host: ArgumentsHost) {
		const ctx = host.switchToHttp();
		const code = this.getStatusCode(exception);

		Logger.error(`[${code}] - ${exception.message}`, 'NestApplication');

		const output: APIErrorResponse = {
			code,
			data: null,
			message: exception.message,
			error: {
				timestamp: new Date().toISOString(),
				path: ctx.getRequest<IncomingMessage>()?.url,
				reasons: this.getErrorDetails(exception),
			},
		};

		return ctx.getResponse<Response>().status(code).json(output);
	}

	private getStatusCode = (exception: CaughtExceptions) =>
		HttpCodes[exception.name] ?? (exception instanceof HttpException ? exception.getStatus() : 500);

	private getErrorDetails = (exception: CaughtExceptions) => {
		if (exception instanceof BadRequestException) {
			return (exception.getResponse() as any).message as string[];
		}
		if (exception instanceof QueryFailedError) {
			return exception.message;
		}
		if (exception instanceof EntityNotFoundError) {
			return exception.message;
		}
		return exception.message;
	};
}
