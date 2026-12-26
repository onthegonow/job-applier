import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  Status,
  interviewing,
  statusChoices,
  statusFromMail,
} from '../../src/job-applier/application-status.js'

type Kind = Parameters<typeof statusFromMail>[1]['kind']
type Row = [string, number | undefined, Kind, number, string | null]
const kinds: Kind[] = [
  'interview_requested',
  'interview_scheduled',
  'interview_cancelled',
  'offer',
  'rejection',
]
const check = ([status, statusSetAt, kind, at, expected]: Row) =>
  assert.equal(
    statusFromMail({ status, statusSetAt }, { kind, at }),
    expected,
    `${status} (${statusSetAt}) + ${kind} at ${at}`,
  )

void test('mail moves an application forward and never back', () => {
  const rows: Row[] = [
    ['Applied', undefined, 'interview_requested', 10, 'Interview Requested'],
    ['Interview Requested', 10, 'interview_scheduled', 20, 'Interview Scheduled'],
    ['Interview Scheduled', 20, 'interview_requested', 10, null],
    ['Interview Complete', 30, 'interview_scheduled', 40, 'Interview Scheduled'],
    ['Interview Scheduled', 20, 'interview_cancelled', 30, 'Interview Requested'],
    ['Negotiating', 20, 'offer', 30, null],
    ['Negotiating', 20, 'rejection', 30, 'Rejected'],
    ['Offer', undefined, 'rejection', 30, null],
    ['New', undefined, 'interview_requested', 10, 'Interview Requested'],
  ]
  rows.forEach(check)
  for (const status of ['Closed', 'Rejected'])
    for (const kind of kinds) check([status, 20, kind, 30, null])
})

void test('mail at or before the last status change, or on an unknown status, changes nothing', () => {
  for (const kind of kinds) {
    check(['Applied', 20, kind, 20, null])
    check(['Applied', 20, kind, 19, null])
    check(['Withdrawn', 20, kind, 30, null])
  }
  for (const status of ['Interview Requested', 'Interview Complete', 'Interviewing'])
    check([status, undefined, 'rejection', 30, null])
})

void test('later interview mail never steps back from a booked interview or an offer', () => {
  const rows: Row[] = [
    ['Interview Scheduled', 20, 'interview_requested', 30, null],
    ['Interview Scheduled', 20, 'interview_scheduled', 30, null],
    ['Interview Complete', 20, 'interview_requested', 30, 'Interview Requested'],
    ['Interview Complete', 20, 'interview_cancelled', 30, null],
    ['Interview Requested', 20, 'interview_cancelled', 30, null],
    ['Offer', 20, 'interview_requested', 30, null],
    ['Offer', 20, 'interview_scheduled', 30, null],
    ['Negotiating', 20, 'interview_requested', 30, null],
    ['Negotiating', 20, 'interview_scheduled', 30, null],
    ['Offer', 20, 'offer', 30, null],
    ['Interview Complete', 20, 'offer', 30, 'Offer'],
    ['Interviewing', 20, 'interview_scheduled', 30, 'Interview Scheduled'],
    // The picker used to store the label of the "In review" stage.
    ['Preparing', undefined, 'interview_requested', 10, 'Interview Requested'],
    ['In review', undefined, 'interview_requested', 10, 'Interview Requested'],
  ]
  rows.forEach(check)
})

void test('the picker follows the pipeline and keeps a legacy value only on its own row', () => {
  assert.deepEqual(Status.options, [
    'New',
    'In review',
    'Applied',
    'Interview Requested',
    'Interview Scheduled',
    'Interview Complete',
    'Offer',
    'Negotiating',
    'Rejected',
    'Closed',
  ])
  assert.deepEqual(interviewing, [
    'Interview Requested',
    'Interview Scheduled',
    'Interview Complete',
    'Offer',
    'Negotiating',
    'Interviewing',
  ])
  assert.deepEqual(statusChoices('New', false), { value: 'New', choices: [...Status.options] })
  assert.deepEqual(statusChoices('Preparing', false), {
    value: 'In review',
    choices: [...Status.options],
  })
  assert.deepEqual(statusChoices('Interviewing', true), {
    value: 'Interviewing',
    choices: [...Status.options.slice(2), 'Interviewing'],
  })
})
