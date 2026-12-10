import { type AiRouterEnv, type CfRequest, createAiRouter } from '@chirag127/oz-ai/worker';

export default {
  fetch(request: Request, env: AiRouterEnv): Promise<Response> {
    return createAiRouter(env)(request as CfRequest);
  },
};
