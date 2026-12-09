import { expect, jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { CustomError } from '@/exceptions';
import type SubscriptionPlanEntity from '@/features/subscription/subscription-plan.entity';
import { SubscriptionPlanStatusEnum } from '@/features/subscription/subscription-plan.entity';
import {
	getSubscriptionPlanEntityMock,
	subscriptionPlanInputPayloads,
} from '@/features/subscription/subscription-plan.mock';
import { subscriptionPlanPolicy } from '@/features/subscription/subscription-plan.policy';
import subscriptionPlanRoutes from '@/features/subscription/subscription-plan.routes';
import { subscriptionPlanService } from '@/features/subscription/subscription-plan.service';
import type { SubscriptionPlanValidator } from '@/features/subscription/subscription-plan.validator';
import {
	testControllerCreate,
	testControllerDeleteSingle,
	testControllerFind,
	testControllerRead,
	testControllerRestoreSingle,
	testControllerStatusUpdate,
	testControllerUpdate,
	withDebugResponse,
} from '@/tests/jest-controller.setup';
import { authorizedSpy } from '@/tests/mocks/policies.mock';

let app: Express;

beforeAll(async () => {
	app = await createApp();
});

beforeEach(() => {
	jest.restoreAllMocks();
});

const controller = 'SubscriptionPlanController';
const basePath = (await subscriptionPlanRoutes()).basePath;
const entryPath = `${basePath}/${getSubscriptionPlanEntityMock().id}`;

testControllerCreate<SubscriptionPlanEntity, SubscriptionPlanValidator>({
	controller: controller,
	route: basePath,
	entityMock: getSubscriptionPlanEntityMock(),
	policy: subscriptionPlanPolicy,
	service: subscriptionPlanService,
	createData: subscriptionPlanInputPayloads.create,
});

testControllerUpdate<SubscriptionPlanEntity, SubscriptionPlanValidator>({
	controller: controller,
	route: entryPath,
	entityMock: getSubscriptionPlanEntityMock(),
	policy: subscriptionPlanPolicy,
	service: subscriptionPlanService,
	updateData: subscriptionPlanInputPayloads.update,
});

testControllerRead<SubscriptionPlanEntity>({
	controller: controller,
	route: entryPath,
	entityMock: getSubscriptionPlanEntityMock(),
	policy: subscriptionPlanPolicy,
});

testControllerDeleteSingle({
	controller: controller,
	route: entryPath,
	policy: subscriptionPlanPolicy,
	service: subscriptionPlanService,
});

testControllerRestoreSingle({
	controller: controller,
	route: `${entryPath}/restore`,
	policy: subscriptionPlanPolicy,
	service: subscriptionPlanService,
});

testControllerFind<SubscriptionPlanEntity, SubscriptionPlanValidator>({
	controller: controller,
	route: basePath,
	entityMock: getSubscriptionPlanEntityMock(),
	policy: subscriptionPlanPolicy,
	service: subscriptionPlanService,
	findData: subscriptionPlanInputPayloads.find,
});

testControllerStatusUpdate<SubscriptionPlanEntity>({
	controller: controller,
	route: `${entryPath}/status/${SubscriptionPlanStatusEnum.INACTIVE}`,
	entityMock: getSubscriptionPlanEntityMock(),
	policy: subscriptionPlanPolicy,
	service: subscriptionPlanService,
});

describe(`${controller} - statusUpdate, plan-specific`, () => {
	it('passes the loaded plan and the requested status to the service', async () => {
		authorizedSpy(subscriptionPlanPolicy);

		const entry = getSubscriptionPlanEntityMock(
			SubscriptionPlanStatusEnum.DRAFT,
		);
		jest.spyOn(subscriptionPlanService, 'findById').mockResolvedValue(
			entry,
		);
		const updateStatus = jest
			.spyOn(subscriptionPlanService, 'updateStatus')
			.mockResolvedValue();

		const response = await request(app).patch(
			`${entryPath}/status/${SubscriptionPlanStatusEnum.ACTIVE}`,
		);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(updateStatus).toHaveBeenCalledWith(
				entry,
				SubscriptionPlanStatusEnum.ACTIVE,
			);
		}, response);
	});

	it('refuses a status the plan does not have', async () => {
		authorizedSpy(subscriptionPlanPolicy);

		const updateStatus = jest.spyOn(
			subscriptionPlanService,
			'updateStatus',
		);

		const response = await request(app).patch(
			`${entryPath}/status/archived`,
		);

		withDebugResponse(() => {
			expect(response.status).toBe(400);
			expect(updateStatus).not.toHaveBeenCalled();
		}, response);
	});

	it('answers a refused move with the service 409', async () => {
		authorizedSpy(subscriptionPlanPolicy);

		jest.spyOn(subscriptionPlanService, 'findById').mockResolvedValue(
			getSubscriptionPlanEntityMock(SubscriptionPlanStatusEnum.ACTIVE),
		);
		jest.spyOn(subscriptionPlanService, 'updateStatus').mockRejectedValue(
			new CustomError(409, 'Invalid status transition'),
		);

		const response = await request(app).patch(
			`${entryPath}/status/${SubscriptionPlanStatusEnum.DRAFT}`,
		);

		withDebugResponse(() => {
			expect(response.status).toBe(409);
		}, response);
	});
});
