extern "C" void start_app();
extern "C" void magpie_reports_setup();
int main() { magpie_reports_setup(); start_app(); return 0; }
