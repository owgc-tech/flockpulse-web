'use server';

import { createTenantAndFoundingAdmin } from '@/src/features/founder-registration/founder-registration.service';

export interface FounderCompleteState {
  success?: boolean;
  tenantId?: string;
  memberId?: string;
  error?: string;
}

export async function completeFounderRegistrationAction(
  accessToken: string,
  _prev: FounderCompleteState,
  formData: FormData
): Promise<FounderCompleteState> {
  if (!accessToken) return { error: 'No active session. Please restart registration.' };

  const communityName = (formData.get('communityName') as string)?.trim();
  const description   = (formData.get('description') as string)?.trim() || null;
  const firstName     = (formData.get('firstName') as string)?.trim();
  const lastName      = (formData.get('lastName') as string)?.trim();
  const gender        = formData.get('gender') as string;
  const maritalStatus = formData.get('maritalStatus') as string;
  const confirmAdult  = formData.get('confirmAdult') === 'on';
  const acceptTerms   = formData.get('acceptTerms') === 'on';
  const acceptAgreements = formData.get('acceptAgreements') === 'on';
  const organizationLegalName = (formData.get('organizationLegalName') as string)?.trim();

  if (!communityName) return { error: 'Community name is required' };
  if (!firstName)     return { error: 'First name is required' };
  if (!lastName)      return { error: 'Last name is required' };
  if (!gender)        return { error: 'Gender is required' };
  if (!maritalStatus) return { error: 'Marital status is required' };
  if (!organizationLegalName) return { error: "Organization's legal name is required" };
  if (organizationLegalName.length > 200) return { error: "Organization's legal name must be 200 characters or fewer" };
  if (!confirmAdult)  return { error: 'Please confirm you are 18 or older.' };
  if (!acceptTerms)   return { error: 'Please accept the Terms of Service and the Privacy Policy.' };
  if (!acceptAgreements) return { error: 'Please accept the Subscription Agreement and the Data Processing Agreement.' };

  try {
    const result = await createTenantAndFoundingAdmin(accessToken, {
      communityName, description, firstName, lastName, gender, maritalStatus, confirmAdult, acceptTerms,
      acceptAgreements, organizationLegalName,
    });
    return { success: true, tenantId: result.tenantId, memberId: result.memberId };
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === 'ALREADY_REGISTERED') {
      return { error: 'This account is already registered to a community.' };
    }
    if (code === 'ADULT_NOT_CONFIRMED') {
      return { error: 'Please confirm you are 18 or older.' };
    }
    if (code === 'TERMS_NOT_ACCEPTED') {
      return { error: 'Please accept the Terms of Service and the Privacy Policy.' };
    }
    if (code === 'AGREEMENTS_NOT_ACCEPTED') {
      return { error: 'Please accept the Subscription Agreement and the Data Processing Agreement.' };
    }
    if (code === 'ORGANIZATION_NAME_INVALID') {
      return { error: "Organization's legal name must be 1 to 200 characters." };
    }
    return { error: 'Registration failed. Please try again or contact support.' };
  }
}
