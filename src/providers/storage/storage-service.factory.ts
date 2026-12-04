import { Configuration } from '@/config/settings.config';
import { LocalStorageService } from '@/providers/storage/storage-local.service';
import { S3StorageService } from '@/providers/storage/storage-s3.service';
import {
	type StorageDriver,
	StorageDriverEnum,
	type StorageService,
} from '@/shared/types/storage.type';

/**
 * One instance per backend, built on first use: an S3 backend refuses to construct without a
 * bucket, so a local-only deployment must never instantiate it just by loading this module.
 */
const instances = new Map<StorageDriver, StorageService>();

function createStorageService(driver: StorageDriver): StorageService {
	switch (driver) {
		case StorageDriverEnum.LOCAL:
			return new LocalStorageService();
		case StorageDriverEnum.S3:
			return new S3StorageService();
		default: {
			const unsupported: never = driver;

			throw new Error(`Unsupported storage driver: ${unsupported}`);
		}
	}
}

/** The backend a stored file lives on - pass the image row's `storage`. */
export function getStorageService(driver: StorageDriver): StorageService {
	const existing = instances.get(driver);

	if (existing) {
		return existing;
	}

	const service = createStorageService(driver);

	instances.set(driver, service);

	return service;
}

export function getConfiguredStorageDriver(): StorageDriver {
	const configured = Configuration.get('storage.driver');

	return configured === StorageDriverEnum.S3
		? StorageDriverEnum.S3
		: StorageDriverEnum.LOCAL;
}

/** The backend new uploads go to. */
export function getDefaultStorageService(): StorageService {
	return getStorageService(getConfiguredStorageDriver());
}
