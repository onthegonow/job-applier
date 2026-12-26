import { createFileRoute } from '@tanstack/react-router'
import { Requires } from '@/components/SetupNotice'
import { Letters } from '@/pages/Letters'

export const Route = createFileRoute('/app/letters')({
  component: () => (
    <Requires needs={['letterProfile']}>
      <Letters />
    </Requires>
  ),
})
