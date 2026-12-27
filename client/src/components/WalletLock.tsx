import { useState } from 'react';
import { User } from '../types';
import PaymentDueModal from './PaymentDueModal';
import { Modal, btn, light } from './Workspace';

export default function WalletLock({ client, close }: { client: User | null; close: () => void }) {
    const [pay, setPay] = useState(false);
    const due = -(client?.wallet_balance || 0);
    if (pay) return <PaymentDueModal isOpen client={client} onClose={close} />;
    return (
        <Modal title="Wallet access restricted" close={close}>
            <div className="flex gap-3 items-center bg-amber-50 p-4 rounded-xl text-amber-900">
                <i className="fa-solid fa-lock text-xl motion-safe:animate-pulse" />
                <p>{due > 0 ? 'Outstanding balance ₹' + due.toFixed(2) + '. Please settle the due amount. ' : ''}
                    Contact your administrator if access remains locked.</p>
            </div>
            <div className="flex justify-end gap-2">
                <button className={light} onClick={close}>OK</button>
                <button className={btn} onClick={() => setPay(true)}>Add Money</button>
            </div>
        </Modal>
    );
}
