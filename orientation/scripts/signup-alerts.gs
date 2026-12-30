// Install deliverSignupAlerts on a five-minute time trigger in the existing orientation mail project.
function deliverSignupAlerts() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1500)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const recipients = (props.getProperty('orientationSignupReviewers') || '').split(',').map(address => address.trim());
    if (!recipients.every(address => /^[^\s,@<>]+@[^\s,@<>]+\.[^\s,@<>]+$/.test(address))) {
      throw new Error('Configure orientation signup reviewers before sending.');
    }
    const ids = callCourse_({action: 'listSignupAlerts'}).ids;
    for (const id of ids) {
      const receipt = 'signup-alert-sent-' + id;
      if (!props.getProperty(receipt)) {
        const alert = callCourse_({action: 'prepareSignupAlert', id: id}).alert;
        if (!alert) continue;
        if (alert.id !== id) {
          throw new Error('Invalid orientation signup alert.');
        }
        if (MailApp.getRemainingDailyQuota() < recipients.length) break;
        MailApp.sendEmail({
          to: recipients.join(','),
          name: 'Chick-fil-A Hueytown Orientation',
          subject: 'Orientation signup needs approval',
          body: 'A new hire requested access to orientation. Sign in to review the request.\n\n' +
            'https://www.cfahueytown.com/orientation/records#requests'
        });
        props.setProperty(receipt, '1');
      }
      callCourse_({action: 'signupAlertSent', id: id});
      props.deleteProperty(receipt);
    }
  } finally {
    lock.releaseLock();
  }
}
