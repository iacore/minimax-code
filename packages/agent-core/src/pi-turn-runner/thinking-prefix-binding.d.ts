import type { Api, Model } from '@earendil-works/pi-ai';

export interface ModelThinkingPrefixBinding {
  readonly thinkingPrefixBinding?: boolean;
}

export declare function hasThinkingPrefixBinding(model: Pick<Model<Api>, 'id'> | undefined): boolean;
