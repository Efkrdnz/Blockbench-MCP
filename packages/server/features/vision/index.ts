import { defineFeature } from '../../core/api.ts';
import { compare } from './compare.ts';
import { filmstrip } from './filmstrip.ts';
import { look } from './look.ts';

export default defineFeature({ id: 'vision', tools: [look, compare, filmstrip] });
