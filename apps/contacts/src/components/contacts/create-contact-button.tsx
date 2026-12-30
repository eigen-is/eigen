// Create contact, which opens the page that adds one: with its label at the top of the sidebar, and on a phone as a
// lone + in the bar above the list.

import { Link } from '@tanstack/react-router';
import { PrimaryActionButton } from '@workspace/ui/components/primary-action-button';

type CreateContactButtonProps = {
    condensed: boolean;
};

export function CreateContactButton({ condensed }: CreateContactButtonProps) {
    return (
        <PrimaryActionButton
            label="Create contact"
            condensed={condensed}
            renderTrigger={(content) => <Link to="/new">{content}</Link>}
        />
    );
}
