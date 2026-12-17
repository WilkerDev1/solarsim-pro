import type { TeamAccount } from '../../../../shared/accounts';
import { LEVEL_LABELS } from '../../../../shared/permissions';
import { customPermissionsText, permissionMatrix, resetPermissions, withLevel, type PermissionsDraft } from '../../../features/accounts/teamAccounts';
import { InfoTip } from '../../simulator/params/ui/InfoTip';
import { roleLabel } from '../accountLabels';

/**
 * Matriz «Permisos por módulo» (ADR 0016): un grupo de opciones por módulo (Sin acceso / Ver / Editar), con el valor del
 * rol marcado y, deshabilitado y explicado, lo que rompería las dependencias. Las reglas vienen de `shared/permissions.ts`
 * a través de `permissionMatrix`; aquí solo se dibujan. Un ADMIN no tiene matriz: siempre todo.
 */
export function AccountPermissionsMatrix({ draft, onChange, disabled, idPrefix }: {
  draft: PermissionsDraft; onChange: (draft: PermissionsDraft) => void; disabled?: boolean; idPrefix: string;
}) {
  const rows = permissionMatrix(draft);
  if (!rows) return (
    <div className="ac-perms">
      <p className="ac-perms-title">Permisos por módulo</p>
      <p className="cb-message">El administrador tiene acceso completo: «{LEVEL_LABELS.edit}» en todos los módulos. No admite cambios por módulo.</p>
    </div>
  );
  const custom = rows.some((row) => row.custom);
  return (
    <fieldset className="ac-perms" disabled={disabled}>
      <legend className="ac-perms-title">Permisos por módulo</legend>
      <div className="ac-perms-bar">
        <p className="cb-message"><span className="ac-perms-key" aria-hidden="true" />Lo que da el rol {roleLabel(draft.role)}</p>
        <button type="button" className="cb-link" disabled={!custom} onClick={() => onChange(resetPermissions(draft))}>Restablecer a los del rol</button>
      </div>
      {rows.map((row) => {
        const id = `${idPrefix}-${row.module}`;
        return (
          <div key={row.module} className="ac-perm" data-custom={row.custom ? '' : undefined}>
            <span id={id} className="ac-perm-name">{row.label}{row.custom && <small> (personalizado)</small>}</span>
            <div role="radiogroup" aria-labelledby={id} aria-describedby={row.note ? `${id}-note` : undefined} className="ac-levels">
              {row.options.map((option) => (
                <label key={option.level} className="ac-level" data-default={option.roleDefault ? '' : undefined}>
                  <input type="radio" name={id} value={option.level} checked={option.checked} disabled={option.disabled} onChange={() => onChange(withLevel(draft, row.module, option.level))} />
                  <span>{option.label}</span>
                  {option.roleDefault && <span className="sr-only"> (valor del rol)</span>}
                </label>
              ))}
            </div>
            {row.note && <p id={`${id}-note`} className="ac-perm-note">{row.note}</p>}
          </div>
        );
      })}
    </fieldset>
  );
}

/** Rol de una fila del equipo, con un indicio discreto si la cuenta tiene permisos personalizados. */
export function AccountRoleSummary({ account }: { account: TeamAccount }) {
  const text = customPermissionsText(account);
  return (
    <span className="ac-role-cell">
      {roleLabel(account.role)}
      {text && <span className="ac-custom-group"><span className="ac-custom">Personalizado</span><span className="cb-tip"><InfoTip text={text} label={`Permisos de ${account.name}`} /></span></span>}
    </span>
  );
}
