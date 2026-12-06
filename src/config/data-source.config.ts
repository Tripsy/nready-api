import 'dotenv/config';
import { DataSource } from 'typeorm';
import { buildSrcPath, SOURCE_EXTENSION } from '@/helpers/system.helper';

const filesExtension = SOURCE_EXTENSION;

const dataSource = new DataSource({
	type: 'postgres',
	host: process.env.DB_HOST || 'localhost',
	port: parseInt(process.env.DB_PORT || '5432', 10),
	username: process.env.DB_USER || 'root',
	password: process.env.DB_PASSWORD || '',
	database: process.env.DB_NAME || 'nready-app',
	synchronize: false,
	logging: false,
	migrationsTableName: 'system.migrations',
	entities: [buildSrcPath(`features/**/*.entity.${filesExtension}`)],
	migrations: [buildSrcPath(`database/migrations/*.${filesExtension}`)],
	subscribers: [
		buildSrcPath(`features/**/*.subscriber.${filesExtension}`),
		buildSrcPath(`shared/subscribers/*.subscriber.${filesExtension}`),
	],
	/*
	 * Connections per process. Every API replica and the scheduler hold their own pool, so
	 * processes x poolSize must stay under Postgres `max_connections` (100 by default) - lower
	 * this as replicas grow, or put PgBouncer in front.
	 */
	poolSize: parseInt(process.env.DB_POOL_SIZE || '10', 10),
});

export default dataSource;
