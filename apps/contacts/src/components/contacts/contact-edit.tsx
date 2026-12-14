// The page form that creates or edits a contact: names, emails, phone numbers, addresses, labels, birthday and notes.
// Routes such as the new-contact route show it and save what it returns. A field the user changed stays, and every
// other field follows the contact it is given, so a sync or a refused Save moves only what nobody touched; the same
// change is what the page asks about before it is left.

import { readableTextColor } from '@workspace/lib/constants/colors';
import { useLabels } from '@workspace/lib/contacts';
import type { Address, Contact, CreateContactInput } from '@workspace/lib/types/contact';
import { contactFullName } from '@workspace/lib/types/contact';
import { useFollowedFields } from '@workspace/lib/use-followed-fields';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { FIELD_MESSAGES, validateEmailAddress } from '@workspace/lib/validation';
import { AvatarEditor } from '@workspace/ui/components/avatar-editor';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { Field, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { Label } from '@workspace/ui/components/label';
import { PageForm } from '@workspace/ui/components/layout/app';
import { Toolbar, ToolbarTitle } from '@workspace/ui/components/layout/toolbar';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar/tooltip-button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { TextField } from '@workspace/ui/components/text-field';
import { Textarea } from '@workspace/ui/components/textarea';
import { useContactAvatarUpload } from '@workspace/ui/components/use-contact-avatar-upload';
import { cn } from '@workspace/ui/lib/utils';
import { Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useId, useRef } from 'react';
import { flushSync } from 'react-dom';

type ContactEditToolbarProps = {
    isNew: boolean;
};

export function ContactEditToolbar({ isNew }: ContactEditToolbarProps) {
    return (
        <Toolbar>
            <ToolbarTitle>{isNew ? 'Create contact' : 'Edit contact'}</ToolbarTitle>
        </Toolbar>
    );
}

type ContactEditProps = {
    contact: Contact;
    isNew: boolean;
    onSave: (data: CreateContactInput, etag: string) => Promise<void>;
    onCancel: () => void;
};

export function ContactEdit({ contact, isNew, onSave, onCancel }: ContactEditProps) {
    const { data: labels = [], error: labelsError } = useLabels();
    const { fields, edit, typing } = useFollowedFields(contactFields(contact));
    const { heldEtag, saveHeld } = useHeldEtag(contact.etag, typing);
    const uploadAvatar = useContactAvatarUpload((avatar) => edit({ avatar }));
    const id = useId();

    const problems = {
        firstName: !fields.firstName.trim() && !fields.lastName.trim() && 'Either first name or last name is required',
        email: fields.email.map(
            (value) => value.trim() !== '' && !validateEmailAddress(value) && FIELD_MESSAGES.invalidEmail,
        ),
    };

    const handleSubmit = async () => {
        if (problems.firstName || problems.email.some(Boolean)) return false;
        const email = fields.email.map((value) => value.trim()).filter(Boolean);
        const phone = fields.phone.filter(Boolean);
        await saveHeld(() => onSave({ ...fields, email, phone }, heldEtag));
    };

    return (
        <div className="h-full flex flex-col overflow-hidden">
            <div className="flex-1 overflow-y-auto app-gutter">
                <div className="pb-20">
                    <PageForm
                        changed={typing}
                        onSubmit={handleSubmit}
                        onCancel={onCancel}
                        submitLabel={isNew ? 'Create' : 'Save'}
                    >
                        <div className="flex justify-center mb-8">
                            <AvatarEditor
                                name={contactFullName(contact)}
                                avatar={fields.avatar}
                                onRemove={fields.avatar ? () => edit({ avatar: '' }) : undefined}
                                onUpload={uploadAvatar}
                            />
                        </div>

                        <div className="space-y-6">
                            <div>
                                <h3 className="text-lg font-medium">Basic information</h3>
                                <p className="text-sm text-muted-foreground">Update your basic contact information.</p>
                            </div>

                            <div className="grid gap-4">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    <TextField
                                        label="First name"
                                        value={fields.firstName}
                                        onChange={(firstName) => edit({ firstName })}
                                        problem={problems.firstName}
                                    />
                                    <TextField
                                        label="Last name"
                                        value={fields.lastName}
                                        onChange={(lastName) => edit({ lastName })}
                                    />
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    <TextField
                                        label="Company"
                                        value={fields.company}
                                        onChange={(company) => edit({ company })}
                                    />
                                    <TextField
                                        label="Job title"
                                        value={fields.jobTitle}
                                        onChange={(jobTitle) => edit({ jobTitle })}
                                    />
                                </div>

                                <Field>
                                    <FieldLabel htmlFor={`${id}-labels`}>Labels</FieldLabel>
                                    <div className="flex flex-wrap gap-2">
                                        {fields.labels.map((labelId) => {
                                            const label = labels.find((l) => l.id === labelId);
                                            return (
                                                <Badge
                                                    key={labelId}
                                                    className="px-3 py-1"
                                                    style={
                                                        label && {
                                                            backgroundColor: label.color,
                                                            color: readableTextColor(label.color),
                                                        }
                                                    }
                                                >
                                                    {label?.name}
                                                    <button
                                                        type="button"
                                                        aria-label="Remove label"
                                                        className="ml-1 hover:text-destructive"
                                                        onClick={() =>
                                                            edit({ labels: fields.labels.filter((l) => l !== labelId) })
                                                        }
                                                    >
                                                        <Trash2 className="h-3 w-3" />
                                                    </button>
                                                </Badge>
                                            );
                                        })}
                                        <Select
                                            value=""
                                            onValueChange={(labelId) => edit({ labels: [...fields.labels, labelId] })}
                                        >
                                            <SelectTrigger id={`${id}-labels`} size="xs">
                                                <SelectValue placeholder="Add label" />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {labels.map((label) => (
                                                    <SelectItem
                                                        key={label.id}
                                                        value={label.id}
                                                        disabled={fields.labels.includes(label.id)}
                                                    >
                                                        {label.name}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    {labelsError && <FieldError>Labels could not be loaded</FieldError>}
                                </Field>
                            </div>
                        </div>

                        <div className="space-y-6">
                            <div>
                                <h3 className="text-lg font-medium">Contact information</h3>
                                <p className="text-sm text-muted-foreground">
                                    Manage how people can reach this contact.
                                </p>
                            </div>

                            <div className="grid gap-6">
                                <ValueRows
                                    label="Email addresses"
                                    rowLabel="Email address"
                                    values={fields.email}
                                    onChange={(email) => edit({ email })}
                                    problems={problems.email}
                                />
                                <ValueRows
                                    label="Phone numbers"
                                    rowLabel="Phone number"
                                    values={fields.phone}
                                    onChange={(phone) => edit({ phone })}
                                />

                                <RepeatableField
                                    label="Addresses"
                                    onAdd={() => edit({ address: [...fields.address, {}] })}
                                    className="gap-4"
                                >
                                    {fields.address.map((address, index) => (
                                        <AddressRow
                                            key={index}
                                            title={`Address ${index + 1}`}
                                            address={address}
                                            onChange={(change) =>
                                                edit({
                                                    address: fields.address.with(index, { ...address, ...change }),
                                                })
                                            }
                                            onRemove={
                                                fields.address.length > 1
                                                    ? () => edit({ address: fields.address.toSpliced(index, 1) })
                                                    : undefined
                                            }
                                        />
                                    ))}
                                </RepeatableField>
                            </div>
                        </div>

                        <div className="space-y-6">
                            <div>
                                <h3 className="text-lg font-medium">Additional information</h3>
                                <p className="text-sm text-muted-foreground">Add extra details about this contact.</p>
                            </div>

                            <div className="grid gap-4">
                                <TextField
                                    label="Birthday"
                                    type="date"
                                    value={fields.birthday}
                                    onChange={(birthday) => edit({ birthday })}
                                />

                                <Field>
                                    <FieldLabel htmlFor={`${id}-notes`}>Notes</FieldLabel>
                                    <Textarea
                                        id={`${id}-notes`}
                                        rows={4}
                                        value={fields.notes}
                                        onChange={(e) => edit({ notes: e.target.value })}
                                        placeholder="Add notes about this contact"
                                    />
                                </Field>
                            </div>
                        </div>
                    </PageForm>
                </div>
            </div>
        </div>
    );
}

// A list shows at least one row, and a Save leaves the blank ones out.
function contactFields(contact: Contact) {
    return {
        firstName: contact.firstName,
        lastName: contact.lastName,
        company: contact.company ?? '',
        jobTitle: contact.jobTitle ?? '',
        email: contact.email.length ? contact.email : [''],
        phone: contact.phone.length ? contact.phone : [''],
        address: contact.address?.length ? contact.address : [{}],
        birthday: contact.birthday ?? '',
        notes: contact.notes ?? '',
        labels: contact.labels ?? [],
        avatar: contact.avatar ?? '',
    };
}

type RepeatableFieldProps = {
    label: string;
    onAdd: () => void;
    className?: string;
    children: ReactNode;
};

function RepeatableField({ label, onAdd, className, children }: RepeatableFieldProps) {
    const rowsRef = useRef<HTMLDivElement>(null);
    // The new row is on the page before its field takes the focus.
    const add = () => {
        flushSync(onAdd);
        rowsRef.current?.lastElementChild?.querySelector('input')?.focus();
    };
    return (
        <div>
            <div className="flex items-center justify-between">
                <Label className="text-base">{label}</Label>
                <Button type="button" variant="outline" size="sm" className="h-7 gap-1" onClick={add}>
                    <Plus className="h-3.5 w-3.5" />
                    <span className="text-xs">Add</span>
                </Button>
            </div>
            <div ref={rowsRef} className={cn('grid gap-3 mt-2', className)}>
                {children}
            </div>
        </div>
    );
}

type ValueRowsProps = {
    label: string;
    rowLabel: string;
    values: string[];
    onChange: (values: string[]) => void;
    problems?: (string | false)[];
};

function ValueRows({ label, rowLabel, values, onChange, problems }: ValueRowsProps) {
    return (
        <RepeatableField label={label} onAdd={() => onChange([...values, ''])}>
            {values.map((value, index) => (
                <div key={index} className="relative flex items-start gap-2">
                    <TextField
                        label={rowLabel}
                        labelClassName="sr-only"
                        placeholder={rowLabel}
                        value={value}
                        onChange={(next) => onChange(values.with(index, next))}
                        problem={problems?.[index]}
                    />
                    {values.length > 1 && (
                        <RemoveRowButton className="mt-1" onClick={() => onChange(values.toSpliced(index, 1))} />
                    )}
                </div>
            ))}
        </RepeatableField>
    );
}

type AddressRowProps = {
    title: string;
    address: Address;
    onChange: (change: Address) => void;
    onRemove?: () => void;
};

function AddressRow({ title, address, onChange, onRemove }: AddressRowProps) {
    return (
        <div className="border rounded-lg p-4 space-y-3">
            <div className="flex justify-between items-center">
                <p className="text-sm font-medium">{title}</p>
                {onRemove && <RemoveRowButton onClick={onRemove} />}
            </div>

            <TextField
                label="Street"
                placeholder="Street address"
                value={address.street ?? ''}
                onChange={(street) => onChange({ street })}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TextField
                    label="City"
                    placeholder="City"
                    value={address.city ?? ''}
                    onChange={(city) => onChange({ city })}
                />
                <TextField
                    label="State"
                    placeholder="State/Province"
                    value={address.state ?? ''}
                    onChange={(state) => onChange({ state })}
                />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TextField
                    label="Postal code"
                    placeholder="Postal/ZIP code"
                    value={address.zipCode ?? ''}
                    onChange={(zipCode) => onChange({ zipCode })}
                />
                <TextField
                    label="Country"
                    placeholder="Country"
                    value={address.country ?? ''}
                    onChange={(country) => onChange({ country })}
                />
            </div>
        </div>
    );
}

function RemoveRowButton({ onClick, className }: { onClick: () => void; className?: string }) {
    return (
        <TooltipButton
            icon={Trash2}
            tooltipText="Remove"
            type="button"
            className={cn('h-7 w-7', className)}
            onClick={onClick}
        />
    );
}
