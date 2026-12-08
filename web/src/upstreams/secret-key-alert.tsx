import { Alert } from '@/components/ui/alert';
import { KeyRound } from '@/components/ui/icons';
import { useServerStatus } from '@/core/use-server-status';

/** The server variable secret headers are sealed with. */
const SECRET_KEY_ENV = 'SYMPHONY_SECRET_KEY';

interface SecretKeyAlertProps {
  /** The upstreams already holding a header marked Secret, named in the alert. Left out, none are named. */
  affected?: readonly string[] | undefined;
}

/**
 * Says that the server can't keep secret headers until it is given a key, and how to give it one. Draws nothing
 * while the server has a key, or before it has said whether it does.
 */
export function SecretKeyAlert({ affected = [] }: SecretKeyAlertProps) {
  const status = useServerStatus().data;
  if (status === undefined || status.secretsAvailable) {
    return null;
  }
  const affectedLine =
    affected.length === 0 ? '' : `${affected.join(', ')} ${affected.length === 1 ? 'has' : 'have'} a secret header. `;
  return (
    <Alert
      variant="warning"
      iconSlot={<KeyRound />}
      title="Secret headers need a key on the server"
      description={
        <>
          {affectedLine}Set <code className="font-mono">{SECRET_KEY_ENV}</code> to a random value of at least{' '}
          {status.secretKeyMinChars} characters in the server’s environment (its <code className="font-mono">.env</code>
          ), then restart it. Until then a header marked Secret is refused. A reference to a server environment variable
          works without it.
        </>
      }
    />
  );
}
