// O que as rotas de campanhas de grupos devolvem para a tela.
import type { DispatchStatus, TargetStatus } from "./rules";

export interface CampaignChip {
  channelId: string;
  label: string;
  photo: string | null;
  connected: boolean;
}

export interface CampaignGroup {
  id: string;
  jid: string;
  channelId: string;
  name: string;
  members: number;
}

export interface Campaign {
  id: string;
  name: string;
  groupIds: string[];
}

export interface CampaignsPayload {
  available: boolean;
  chips: CampaignChip[];
  groups: CampaignGroup[];
  campaigns: Campaign[];
}

export interface DispatchMedia {
  path: string;
  type: string;
  mime: string;
  name: string | null;
}

export interface Dispatch {
  id: string;
  campaignId: string | null;
  campaignName: string;
  text: string;
  media: DispatchMedia | null;
  forwarded: boolean;
  link: { label: string; url: string } | null;
  status: DispatchStatus;
  /** Hora marcada ou, no envio imediato, quando foi criado. */
  at: string;
  resent: boolean;
  targets: number;
  sent: number;
  failed: number;
  delivered: number;
  read: number;
  clicks: number;
  visitors: number;
}

export interface DispatchTarget {
  jid: string;
  name: string;
  members: number;
  chip: string;
  status: TargetStatus;
  error: string | null;
  delivered: number;
  read: number;
}

export interface DispatchesPayload {
  available: boolean;
  days: number;
  dispatches: Dispatch[];
  readsPerDay: { day: string; reads: number }[];
}
