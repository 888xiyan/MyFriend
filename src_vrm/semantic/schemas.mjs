/**
 * 第 3 层：语义与对话层 — Slot 0 与 Slot 1 的严格 JSON Schema。
 */

import { EXPRESSION_ENUM, GESTURE_ENUM, OPERATION_ENUM } from '../assets/schema.mjs';

export const SLOT0_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['operation', 'base', 'intents'],
  properties: {
    operation: { type: 'string', enum: OPERATION_ENUM },
    base: {
      type: 'object',
      additionalProperties: false,
      required: ['switchBase', 'intensity', 'rest'],
      properties: {
        switchBase: { type: 'boolean' },
        intensity: { type: 'number', minimum: 0, maximum: 1 },
        rest: { type: 'boolean' },
      },
    },
    intents: {
      type: 'array',
      maxItems: 4,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['part', 'side', 'action', 'height', 'amplitude', 'speed', 'hold', 'delay'],
        properties: {
          part: { type: 'string', enum: ['arm', 'head', 'torso', 'body'] },
          side: { type: 'string', enum: ['left', 'right', 'center'] },
          action: { type: 'string' },
          height: { type: 'string', enum: ['low', 'mid', 'high'] },
          amplitude: { type: 'number', minimum: 0, maximum: 1.2 },
          speed: { type: 'number', minimum: 0.3, maximum: 2.0 },
          hold: { type: 'number', minimum: 0, maximum: 10 },
          delay: { type: 'number', minimum: 0, maximum: 5 },
        },
      },
    },
  },
});

export const SLOT1_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'expression', 'gesture', 'engagement'],
  properties: {
    reply: { type: 'string', minLength: 1, maxLength: 160 },
    expression: { type: 'string', enum: EXPRESSION_ENUM },
    gesture: { type: 'string', enum: GESTURE_ENUM },
    engagement: { type: 'string', enum: ['short', 'continuous'] },
  },
});
