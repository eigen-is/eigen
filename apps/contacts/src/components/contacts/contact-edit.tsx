// The page form that creates or edits a contact: names, emails, phone numbers, addresses, labels, birthday and notes.
// Routes such as the new-contact route show it and save what it returns. A field the user changed stays, and every
// other field follows the contact it is given, so a sync or a refused Save moves only what nobody touched; the same
// change is what the page asks about before it is left.

import { readableTextColor } from '@workspace/lib/constants/colors';
import { useLabels } from '@workspace/lib/contacts';
import type { Address, Contact, CreateContactInput } from '@workspace/lib/types/contact';
import { useFollowedFields } from '@workspace/lib/use-followed-fields';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { FIELD_MESSAGES, validateEmailAddress } from '@workspace/lib/validation';
import { Badge } from '@workspace/ui/components/badge';
import { Field, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { PageForm, SettingsSection } from '@workspace/ui/components/layout/app';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { TextField } from '@workspace/ui/components/text-field';
import { Textarea } from '@workspace/ui/components/textarea';
import { PersonSection } from '@workspace/ui/components/user';
import { RemoveRowButton, RepeatableField, ValueRows } from '@workspace/ui/components/value-rows';
import { Trash2 } from 'lucide-react';
import { useId } from 'react';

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
    const id = useId();

    const problems = {
        firstName: !fields.firstName.trim() && !fields.lastName.trim() && 'Add a first or last name',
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
        <PageForm changed={typing} onSubmit={handleSubmit} onCancel={onCancel} submitLabel={isNew ? 'Create' : 'Save'}>
            <PersonSection contact={contact} fields={fields} onChange={edit} firstNameProblem={problems.firstName}>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <TextField label="Company" value={fields.company} onChange={(company) => edit({ company })} />
                    <TextField label="Job title" value={fields.jobTitle} onChange={(jobTitle) => edit({ jobTitle })} />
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
                                        onClick={() => edit({ labels: fields.labels.filter((l) => l !== labelId) })}
                                    >
                                        <Trash2 className="h-3 w-3" />
                                    </button>
                                </Badge>
                            );
                        })}
                        <OptionSelect
                            id={`${id}-labels`}
                            size="xs"
                            placeholder="Add label"
                            value={undefined}
                            onChange={(labelId) => edit({ labels: [...fields.labels, labelId] })}
                            options={labels.map((label) => ({
                                value: label.id,
                                label: label.name,
                                disabled: fields.labels.includes(label.id),
                            }))}
                        />
                    </div>
                    {labelsError && <FieldError>Labels could not be loaded</FieldError>}
                </Field>
            </PersonSection>

            <SettingsSection title="Contact information">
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
            </SettingsSection>

            <SettingsSection title="Additional information">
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
                        />
                    </Field>
                </div>
            </SettingsSection>
        </PageForm>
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

            <TextField label="Street" value={address.street ?? ''} onChange={(street) => onChange({ street })} />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TextField label="City" value={address.city ?? ''} onChange={(city) => onChange({ city })} />
                <TextField label="State" value={address.state ?? ''} onChange={(state) => onChange({ state })} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TextField
                    label="Postal code"
                    value={address.zipCode ?? ''}
                    onChange={(zipCode) => onChange({ zipCode })}
                />
                <TextField
                    label="Country"
                    value={address.country ?? ''}
                    onChange={(country) => onChange({ country })}
                />
            </div>
        </div>
    );
}
