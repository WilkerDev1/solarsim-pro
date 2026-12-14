import React from 'react';
import { ACCOUNT_ERROR_CODES } from '../../../../shared/accounts';
import type { AccessBlock } from '../../../store/types';
import { pendingCountText } from '../pendingChanges';
import { AccountEmail, GateCard, mutedText, primaryClass, type GateCardProps } from './gateUi';

/** El servidor dijo que la cuenta de este equipo ya no tiene acceso: sus datos están archivados y la puerta lo explica. */
export const BlockedCard: React.FC<GateCardProps & { block: AccessBlock; onSignIn: () => void }> = ({ block, onSignIn, ...card }) => (
  <GateCard {...card} screen="blocked" stage="blocked" compact
    title={block.code === ACCOUNT_ERROR_CODES.organizationRetired ? 'Tu cuenta ya no tiene acceso' : 'Tu cuenta está suspendida'}
    tip={{ label: 'Qué pasa con mis datos', text: 'Las propuestas y demás datos de la organización siguen archivados en este equipo: no se borró nada, pero no se pueden abrir sin una cuenta activa. Si reactivan la tuya, al iniciar sesión vuelve todo y se sube lo pendiente.' }}
    lead="Un administrador retiró el acceso de esta cuenta. Tus datos se conservan en este equipo, pero no se pueden abrir."
    detail={<>
      <AccountEmail>{block.email}</AccountEmail>
      {block.pendingCount > 0 && <p className={`m-0 text-[13px] ${mutedText}`}>Se guarda{block.pendingCount === 1 ? '' : 'n'} también {pendingCountText(block.pendingCount)}.</p>}
    </>}
  >
    <button type="button" onClick={onSignIn} className={primaryClass}>Iniciar sesión</button>
    <p className={`m-0 border-t border-[#e6eaef] pt-4 text-xs leading-relaxed dark:border-[#2c3138] ${mutedText}`}>¿Crees que es un error? Habla con un administrador de Electsun.</p>
  </GateCard>
);
