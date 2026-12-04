import { createReadStream, type Dirent } from 'node:fs';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Configuration } from '@/config/settings.config';
import { NotFoundError } from '@/exceptions';
import { buildRootPath } from '@/helpers/system.helper';
import {
	StorageDriverEnum,
	type StorageReadTarget,
	type StorageService,
	type StoredFile,
} from '@/shared/types/storage.type';

/**
 * Files under one root directory. A relative root resolves from the process root (`/app` in
 * the production image), so the default `storage/uploads` is the directory a volume is
 * mounted over.
 */
export class LocalStorageService implements StorageService {
	readonly driver = StorageDriverEnum.LOCAL;

	private readonly root: string;

	constructor() {
		const configured = Configuration.get('storage.local.root');

		this.root = path.isAbsolute(configured)
			? configured
			: buildRootPath(configured);
	}

	async put(key: string, body: Buffer): Promise<string> {
		const target = this.resolve(key);

		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, body, { flag: 'wx' });

		return key;
	}

	async delete(storedPath: string): Promise<void> {
		try {
			await unlink(this.resolve(storedPath));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				throw error;
			}
		}
	}

	async read(storedPath: string): Promise<StorageReadTarget> {
		const target = this.resolve(storedPath);

		try {
			const info = await stat(target);

			return {
				kind: 'stream',
				stream: createReadStream(target),
				size: info.size,
			};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				throw new NotFoundError();
			}

			throw error;
		}
	}

	async *list(prefix: string): AsyncIterable<StoredFile> {
		let entries: Dirent[];

		try {
			entries = await readdir(this.resolve(prefix), {
				withFileTypes: true,
			});
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return;
			}

			throw error;
		}

		for (const entry of entries) {
			if (!entry.isFile()) {
				continue;
			}

			const key = `${prefix}${entry.name}`;

			try {
				const info = await stat(this.resolve(key));

				yield { path: key, modifiedAt: info.mtime };
			} catch (error) {
				// Removed between the listing and the stat - a discard racing the listing
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
					throw error;
				}
			}
		}
	}

	keyOf(storedPath: string): string | null {
		if (
			!storedPath ||
			path.isAbsolute(storedPath) ||
			storedPath.split('/').includes('..')
		) {
			return null;
		}

		return storedPath;
	}

	/**
	 * Paths come from image rows that once came from clients, so the resolved file is held to
	 * the root even though `keyOf` already refuses traversal.
	 */
	private resolve(storedPath: string): string {
		const key = this.keyOf(storedPath);
		const target = key ? path.resolve(this.root, key) : '';

		if (!key || !target.startsWith(`${this.root}${path.sep}`)) {
			throw new Error(`Invalid local storage path: ${storedPath}`);
		}

		return target;
	}
}
