// Takes a visitor of a call page to the login, which brings them back to the same call.

import { useNavigate } from '@tanstack/react-router';
import { Button } from '@workspace/ui/components/button';
import { loginLocation } from '@workspace/ui/components/layout/pages';

export function SignInButton() {
    const navigate = useNavigate();
    return (
        <Button variant="outline" onClick={() => navigate(loginLocation({ publicHref: window.location.href }))}>
            Sign in
        </Button>
    );
}
