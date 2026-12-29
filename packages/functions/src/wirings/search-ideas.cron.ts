import { wireScheduler } from '#pikku/scheduler'
import { renewSearchIdeas } from '../functions/app/search-ideas.function.js'

// It also runs at launch. This is for a launch without an assistant.
wireScheduler({ name: 'renewSearchIdeas', schedule: '30 * * * *', func: renewSearchIdeas })
