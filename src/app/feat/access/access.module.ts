import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '@feat/users/types';
import { AccessController } from './access.controller';
import { AccessService } from './access.service';
import { AccessPurchase } from './purchase.entity';

@Module({
	imports: [TypeOrmModule.forFeature([User, AccessPurchase])],
	controllers: [AccessController],
	providers: [AccessService],
	exports: [AccessService],
})
export class AccessModule {}
