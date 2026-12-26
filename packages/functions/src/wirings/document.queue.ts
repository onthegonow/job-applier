import { wireQueueWorker } from '#pikku/queue'
import {
  generateDocument,
  reviewAndAmendDocument,
} from '../functions/workflow/document.function.js'

// Document runs saved before the assistant could be chosen resume on their own stored steps, which
// name these two functions. No current workflow does, so Pikku would report them as unused (PKU563),
// and `disabled` would strand those runs. A queue keeps them wired without a way in from outside:
// nothing adds to it. Delete this file with the two functions once no such run can be left.
wireQueueWorker({ name: 'saved-document-draft', func: generateDocument })
wireQueueWorker({ name: 'saved-document-review', func: reviewAndAmendDocument })
