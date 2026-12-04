import type { Readable } from 'node:stream';

/**
 * Same values as `ImageStorageEnum` on the image row, kept separate so the provider layer does
 * not import a feature entity. The row's `storage` decides which backend reads or removes its
 * file, so local and S3 rows keep working side by side after the configured driver changes.
 */
export const StorageDriverEnum = {
	LOCAL: 'local',
	S3: 's3',
} as const;

export type StorageDriver =
	(typeof StorageDriverEnum)[keyof typeof StorageDriverEnum];

/**
 * What a read resolves to: a local file is streamed by the API, an S3 object is handed to the
 * client as a short-lived presigned URL so the bytes never pass through the API.
 */
export type StorageReadTarget =
	| { kind: 'stream'; stream: Readable; size: number }
	| { kind: 'redirect'; url: string };

/** A file found by `list`: its `path` in the form an image row stores it. */
export type StoredFile = {
	readonly path: string;
	readonly modifiedAt: Date;
};

export interface StorageService {
	readonly driver: StorageDriver;

	/**
	 * Stores the bytes under `key` and returns the value kept in the image row's `path`: the
	 * key itself for local storage, the object URL for S3.
	 */
	put(key: string, body: Buffer, mime: string): Promise<string>;

	/** Removes the file a stored `path` points at. A file already gone is not an error. */
	delete(path: string): Promise<void>;

	read(path: string): Promise<StorageReadTarget>;

	/**
	 * The files directly under a key prefix ending in `/` (`cash-flow/pending/`). A prefix
	 * with nothing stored under it yields nothing rather than failing.
	 */
	list(prefix: string): AsyncIterable<StoredFile>;

	/**
	 * The object key of a stored `path` (`<section>/<entity_id|pending>/<uuid>.<ext>`), or
	 * `null` when the path does not belong to this backend. Callers hold client-supplied paths
	 * to a section prefix through this.
	 */
	keyOf(path: string): string | null;
}
