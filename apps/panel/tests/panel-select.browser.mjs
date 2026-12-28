// Test the visible portalled control, including its exact (possibly empty) public ID.
export async function selectChoice(trigger, value) {
  await trigger.click();
  const list = trigger.page().getByRole('listbox');
  await list.locator(`[role="option"][data-value=${JSON.stringify(String(value))}]`).click();
  await list.waitFor({ state: 'hidden' });
}
