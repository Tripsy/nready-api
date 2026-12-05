import {
	DeleteObjectCommand,
	GetObjectCommand,
	PutObjectCommand,
	paginateListObjectsV2,
	S3Client,
} from '@aws-sdk/client-s3';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Configuration } from '@/config/settings.config';
import {
	StorageDriverEnum,
	type StorageReadTarget,
	type StorageService,
	type StoredFile,
} from '@/shared/types/storage.type';

/**
 * A private bucket. The stored `path` is the full object URL - the shape the rows written by
 * star-ui's former upload route already carry - and the key is read back from its pathname.
 * Reads are presigned, so the bucket never needs a public policy.
 *
 * Credentials come from the default chain: the EC2 instance role in production, the
 * `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` environment pair anywhere else.
 */
export class S3StorageService implements StorageService {
	readonly driver = StorageDriverEnum.S3;

	private readonly client: S3Client;
	private readonly bucket: string;
	private readonly region: string;

	constructor() {
		this.bucket = Configuration.get('storage.s3.bucket');
		this.region = Configuration.get('aws.region');

		if (!this.bucket) {
			throw new Error('AWS_S3_BUCKET is not configured');
		}

		this.client = new S3Client({
			region: this.region,
			credentials: defaultProvider(),
		});
	}

	async put(key: string, body: Buffer, mime: string): Promise<string> {
		await this.client.send(
			new PutObjectCommand({
				Bucket: this.bucket,
				Key: key,
				Body: body,
				ContentType: mime,
				/*
				 * Keys end in a fresh UUID, so an object's bytes never change under its URL -
				 * CloudFront (public sections) and browsers may keep it for good. A replaced
				 * image is a new key, never an overwrite.
				 */
				CacheControl: 'public, max-age=31536000, immutable',
			}),
		);

		return this.objectUrl(key);
	}

	/**
	 * `ListObjectsV2` returns every key under the prefix, nested ones included; keys with a
	 * further `/` are skipped so the result matches the local backend's one-level listing.
	 */
	async *list(prefix: string): AsyncIterable<StoredFile> {
		const pages = paginateListObjectsV2(
			{ client: this.client },
			{ Bucket: this.bucket, Prefix: prefix },
		);

		for await (const page of pages) {
			for (const object of page.Contents ?? []) {
				const key = object.Key;

				if (!key || key.slice(prefix.length).includes('/')) {
					continue;
				}

				yield {
					path: this.objectUrl(key),
					modifiedAt: object.LastModified ?? new Date(),
				};
			}
		}
	}

	async delete(storedPath: string): Promise<void> {
		await this.client.send(
			new DeleteObjectCommand({
				Bucket: this.bucket,
				Key: this.requireKey(storedPath),
			}),
		);
	}

	async read(storedPath: string): Promise<StorageReadTarget> {
		const url = await getSignedUrl(
			this.client,
			new GetObjectCommand({
				Bucket: this.bucket,
				Key: this.requireKey(storedPath),
			}),
			{ expiresIn: Configuration.get('storage.s3.presignTtl') },
		);

		return { kind: 'redirect', url };
	}

	/**
	 * Only a URL on this bucket's virtual-hosted endpoint counts; the region part is not
	 * pinned, so rows written before a region change still resolve.
	 */
	keyOf(storedPath: string): string | null {
		let url: URL;

		try {
			url = new URL(storedPath);
		} catch {
			return null;
		}

		if (
			url.protocol !== 'https:' ||
			!url.hostname.startsWith(`${this.bucket}.s3.`) ||
			!url.hostname.endsWith('.amazonaws.com')
		) {
			return null;
		}

		const key = decodeURIComponent(url.pathname.replace(/^\//, ''));

		return key && !key.split('/').includes('..') ? key : null;
	}

	/** The stored `path` of a key - the URL `keyOf` reads the key back from. */
	private objectUrl(key: string): string {
		return `https://${this.bucket}.s3.${this.region}.amazonaws.com/${key}`;
	}

	private requireKey(storedPath: string): string {
		const key = this.keyOf(storedPath);

		if (!key) {
			throw new Error(`Invalid S3 storage path: ${storedPath}`);
		}

		return key;
	}
}
