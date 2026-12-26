import { MANUAL_STATUSES } from '@/features/subscription/subscription.entity';
import {
	validateParamsWhenEnum,
	validateParamsWhenId,
} from '@/middleware/validate-params.middleware';
import type { FeatureRoutesModule } from '@/shared/types/routes.type';

export default async () => {
	const { subscriptionController } = await import(
		'@/features/subscription/subscription.controller'
	);

	const config: FeatureRoutesModule<typeof subscriptionController> = {
		basePath: '/subscriptions',
		controller: subscriptionController,
		routes: {
			create: {
				path: '',
				method: 'post',
			},
			read: {
				path: '/:id',
				method: 'get',
				handlers: [validateParamsWhenId('id')],
			},
			update: {
				path: '/:id',
				method: 'put',
				handlers: [validateParamsWhenId('id')],
			},
			delete: {
				path: '/:id',
				method: 'delete',
				handlers: [validateParamsWhenId('id')],
			},
			restore: {
				path: '/:id/restore',
				method: 'patch',
				handlers: [validateParamsWhenId('id')],
			},
			find: {
				path: '',
				method: 'get',
			},
			evidence: {
				path: '/:id/evidence',
				method: 'get',
				handlers: [validateParamsWhenId('id')],
			},
			cancel: {
				path: '/:id/cancel',
				method: 'post',
				handlers: [validateParamsWhenId('id')],
			},
			statusUpdate: {
				path: '/:id/status/:status',
				method: 'patch',
				handlers: [
					validateParamsWhenId('id'),
					validateParamsWhenEnum({
						status: [...MANUAL_STATUSES],
					}),
				],
			},
		},
	};

	return config;
};
