import React, { useId, useRef } from 'react';
import { ACCOUNT_ERROR_CODES } from '../../../../shared/accounts';
import type { AccessBlock } from '../../../store/types';
import { InfoTip } from '../../../components/simulator/params/ui/InfoTip';
import { pendingCountText } from '../pendingChanges';
import { Brand, cardClass, mutedText, primaryClass, titleClass, useFocusOnChange } from './gateUi';

/** El servidor dijo que la cuenta de este equipo ya no tiene acceso: sus datos están archivados y la puerta lo explica. */
export const BlockedCard: React.FC<{ block: AccessBlock; isDark: boolean; staging: boolean; focusOnMount?: boolean; onSignIn: () => void }> = ({ block, isDark, staging, focusOnMount = false, onSignIn }) => {
  const id = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  useFocusOnChange(titleRef, 'blocked', focusOnMount);
  const retired = block.code === ACCOUNT_ERROR_CODES.organizationRetired;
  return (
    <main aria-labelledby={`${id}-title`} data-testid="access-gate" data-stage="blocked" className={`${cardClass} flex flex-col gap-6`}>
      <Brand isDark={isDark} staging={staging} compact />
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <h1 id={`${id}-title`} ref={titleRef} tabIndex={-1} className={titleClass}>{retired ? 'Tu cuenta ya no tiene acceso' : 'Tu cuenta está suspendida'}</h1>
          <InfoTip label="Qué pasa con mis datos" text="Las propuestas y demás datos de la organización siguen archivados en este equipo: no se borró nada, pero no se pueden abrir sin una cuenta activa. Si reactivan la tuya, al iniciar sesión vuelve todo y se sube lo pendiente." />
        </div>
        <p className={`m-0 text-sm leading-relaxed ${mutedText}`}>Un administrador retiró el acceso de esta cuenta. Tus datos se conservan en este equipo, pero no se pueden abrir.</p>
        <p className="m-0 mt-1 break-all text-[13px]">{block.email}</p>
        {block.pendingCount > 0 && <p className={`m-0 text-[13px] ${mutedText}`}>Se guarda{block.pendingCount === 1 ? '' : 'n'} también {pendingCountText(block.pendingCount)}.</p>}
      </div>
      <button type="button" onClick={onSignIn} className={primaryClass}>Iniciar sesión</button>
      <p className={`m-0 border-t border-[#e6eaef] pt-4 text-xs leading-relaxed dark:border-[#2c3138] ${mutedText}`}>¿Crees que es un error? Habla con un administrador de Electsun.</p>
    </main>
  );
};
