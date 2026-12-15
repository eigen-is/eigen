// One contact shown as a card: name, job title, company, emails, phone numbers, addresses, birthday and notes. Views
// such as Contacts' detail and the .vcf preview show it.

import { readableTextColor } from '@workspace/lib/constants/colors';
import { formatDateOnly } from '@workspace/lib/date';
import { usePublicConfig } from '@workspace/lib/public';
import type { Address, Contact } from '@workspace/lib/types/contact';
import { contactFullName, contactPicture } from '@workspace/lib/types/contact';
import { cleanAddress } from '@workspace/lib/validation';
import { cn } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import { Building, Calendar, Mail, MapPin, Phone } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '../badge';
import { DetailSection } from '../layout/app/detail-item';
import { LinkedText } from '../linked-text';
import { MailComposeLink } from './mail-compose-link';
import { UserDetailHero } from './user-detail-hero';

type ContactDetailCardProps = {
    contact: Contact;
    labels: readonly { name: string; color?: string }[];
    // The mail account its addresses write from, such as a team's. Without one, the viewer's own.
    mailOwnerId?: string;
    className?: string;
};

export function ContactDetailCard({ contact, labels, mailOwnerId, className }: ContactDetailCardProps) {
    const addresses = contact.address ?? [];
    const mailDomain = usePublicConfig().data?.mailDomain;

    return (
        <div className={cn('flex flex-col md:flex-row gap-8', className)}>
            <UserDetailHero
                layout="profile"
                name={contactFullName(contact)}
                avatar={contactPicture(contact, mailDomain)}
                subtitle={
                    contact.company && contact.jobTitle ? `${contact.jobTitle} at ${contact.company}` : contact.jobTitle
                }
                badges={
                    labels.length > 0
                        ? labels.map((label, index) => (
                              <Badge
                                  key={index}
                                  style={
                                      label.color
                                          ? { backgroundColor: label.color, color: readableTextColor(label.color) }
                                          : undefined
                                  }
                                  className="px-2 py-1"
                              >
                                  {label.name}
                              </Badge>
                          ))
                        : null
                }
            />

            <div className="flex-1 min-w-0">
                <DetailSection label="Contact information">
                    <div className="space-y-4">
                        {contact.email.length > 0 && (
                            <Field icon={Mail} label="Email">
                                {contact.email.map(cleanAddress).map((email, index) => (
                                    <div key={index}>
                                        <MailComposeLink email={email} ownerId={mailOwnerId} className="text-primary" />
                                    </div>
                                ))}
                            </Field>
                        )}

                        {contact.phone.length > 0 && contact.phone[0].length > 0 && (
                            <Field icon={Phone} label="Phone">
                                {contact.phone.map((phone, index) => (
                                    <div key={index}>
                                        <a href={`tel:${phone}`} className="text-primary hover:underline">
                                            {phone}
                                        </a>
                                    </div>
                                ))}
                            </Field>
                        )}

                        {contact.company && (
                            <Field icon={Building} label="Company">
                                {contact.company}
                                {contact.jobTitle && ` - ${contact.jobTitle}`}
                            </Field>
                        )}

                        {contact.birthday && (
                            <Field icon={Calendar} label="Birthday">
                                {formatDateOnly(contact.birthday)}
                            </Field>
                        )}
                    </div>
                </DetailSection>

                {addresses.length > 0 && Object.keys(addresses[0]).length > 0 && (
                    <DetailSection label="Addresses">
                        <div className="space-y-4">
                            {addresses.map((address, index) => (
                                <Field
                                    key={index}
                                    icon={MapPin}
                                    label={addresses.length > 1 ? `Address ${index + 1}` : 'Address'}
                                >
                                    {formatAddress(address)}
                                </Field>
                            ))}
                        </div>
                    </DetailSection>
                )}

                {contact.notes && (
                    <DetailSection label="Notes">
                        <div className="whitespace-pre-wrap">
                            <LinkedText text={contact.notes} truncate />
                        </div>
                    </DetailSection>
                )}
            </div>
        </div>
    );
}

function Field({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
    return (
        <div className="space-y-2">
            <h4 className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                <Icon className="h-4 w-4" />
                {label}
            </h4>
            <div className="space-y-2 pl-6">{children}</div>
        </div>
    );
}

function formatAddress(address: Address) {
    return [address.street, address.city, address.state, address.zipCode, address.country].filter(Boolean).join(', ');
}
